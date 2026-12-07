import type { Id } from "@grasp-os/runtime/app";
import { GraspClient } from "@grasp-os/runtime/host";
import { GraspError } from "@grasp-os/runtime/page";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import { pageLimits } from "@grasp-os/shared/pages";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { QuerySubscriptions } from "../src/query-subscriptions.ts";
import { revokeRelease } from "../src/release-retention.ts";
import { definedWith, withFiles } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { makeLive } from "./live-version.ts";
import { apiOf, notesFiles, referenceTo } from "./notes-client-app.ts";
import type { Opened } from "./page-client.ts";
import {
  clientFor,
  eventually,
  memberOf,
  mockSessionIdp,
  openedApp,
  pageTransport,
  reading,
  requestOf,
  shown,
  silentlyRetitle,
  slowNetwork,
  storeObjectOf,
  titles,
  until,
} from "./page-client.ts";
import { person as actingAs } from "./sealed-apps.ts";
import { openRpc } from "./sign-in.ts";

// A page's save is done when the page shows it: core answers a mutation
// only once every query the page follows that its commit changed was
// pushed its new result and the page took it (query-subscriptions.ts
// `settled`), so code after `await` never sees what was there before.
// Through the real client, core's connection and the store; the network
// between page and core is the test's, which holds pushes, and the
// page's taking of them, to deliver them in the order a case needs,
// never by time.

mockSessionIdp();

/**
 * The Notes App with a list every member reads and writes (`tasks`), and
 * a rename whose server trims what it was sent.
 */
const sharedApp = withFiles(
  definedWith(notesFiles, {
    op: "addTable",
    name: "tasks",
    fields: { title: "v.string()" },
    access: { read: "appMembers", write: "appMembers" },
  }),
  {
    "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}
export const rename = mutation({
  args: { id: v.id("notes"), title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("notes", args.id, { title: args.title.trim() });
    return null;
  },
});

export const tasks = query({
  args: {},
  returns: v.array(doc("tasks")),
  handler: async (ctx) => await ctx.db.query("tasks").take(50),
});

export const addTask = mutation({
  args: { title: v.string() },
  returns: v.id("tasks"),
  handler: async (ctx, args) => await ctx.db.insert("tasks", args),
});
`,
  }
);

/** The shared App's own functions. */
const sharedOf = (opened: Opened) => ({
  rename: referenceTo<{ id: Id<"notes">; title: string }, null, "mutation">(
    opened.release,
    "notes.rename"
  ),
  tasks: referenceTo<Record<never, never>, { title: string }[], "query">(
    opened.release,
    "notes.tasks"
  ),
  addTask: referenceTo<{ title: string }, string, "mutation">(
    opened.release,
    "notes.addTask"
  ),
});

const pageArgs = { pagination: { pageSize: 10 } };

/** The titles of a list value as the page saw it. */
const titlesIn = (value: unknown) => shown({ value, error: undefined });

/** The titles of the tasks a value holds, in order of title. */
const taskTitles = (value: unknown): string[] =>
  z
    .array(z.object({ title: z.string() }))
    .parse(value)
    .map(({ title }) => title)
    .toSorted();

/**
 * Live queries read by the test itself, of `opened`'s store: what `value`
 * holds when each read runs, as read at the store's generations then,
 * under `roles`; a read a write causes admitted only while `budget.open`;
 * and a page that takes each push once `taking`, if set, settles.
 */
const testReads = (opened: Opened) => {
  const storeId = storeIdSchema.parse(opened.release.store?.storeId);
  const store = storeObjectOf(opened);
  const reader = { userId: opened.userId };
  const state: {
    value: string;
    roles: string;
    budget: { open: boolean };
    taking: Promise<unknown> | undefined;
  } = {
    value: "before",
    roles: "builder",
    budget: { open: true },
    taking: undefined,
  };
  // The gate's looks at access, counted, and the one a push waits at,
  // when the test holds it (`holdNextPushAtGate`).
  const looks = { made: 0, held: 0, arming: false };
  const heldRoles = Promise.withResolvers<string>();
  const queries = new QuerySubscriptions<typeof reader>(env, {
    check: async () => await Promise.resolve(reader),
    access: async () => {
      looks.made += 1;
      const roles =
        looks.made === looks.held
          ? await heldRoles.promise
          : await Promise.resolve(state.roles);
      return { access: "open" as const, roles };
    },
    admit: async () => await Promise.resolve(state.budget.open),
    revocable: false,
    uncached: () => true,
    forget: () => {
      // Each reading is the test's own.
    },
    evaluate: async () => {
      if (looks.arming) {
        looks.arming = false;
        // The look after this read, then its push's own.
        looks.held = looks.made + 2;
      }
      return {
        result: { ok: true as const, value: state.value },
        reads: {
          storeId,
          readSet: await store.generations(storeId, ["notes"]),
        },
      };
    },
  });
  const pushed: unknown[] = [];
  // The frame that follows the list, and makes the saves.
  const frame = {};
  const subscription = queries.subscribe(
    reader,
    opened.app,
    undefined,
    requestOf(apiOf(opened.release).list, { pagination: {} }),
    new RpcStub(async (push: QuerySnapshotPush) => {
      pushed.push(push.result);
      await state.taking;
    }),
    undefined,
    frame
  );
  /**
   * Holds the push of the next read at its gate, until `roles` is told
   * what the person reads with by then.
   */
  const holdNextPushAtGate = () => {
    looks.arming = true;
    return {
      waiting: () => looks.held > 0 && looks.made >= looks.held,
      roles: (roles: string) => {
        heldRoles.resolve(roles);
      },
    };
  };
  /** What the store's notes are at now, as a commit names it. */
  const committed = async () => ({
    storeId,
    generations: await store.generations(storeId, ["notes"]),
  });
  /**
   * Waits as core does before it answers the frame's save of `commit`,
   * by default what the store's notes are at now.
   */
  const settled = async (commit?: Awaited<ReturnType<typeof committed>>) => {
    await queries.settled(opened.app, commit ?? (await committed()), frame);
  };
  return {
    state,
    pushed,
    subscription,
    committed,
    settled,
    holdNextPushAtGate,
  };
};

describe("a save is done when the page shows it", { timeout: 120_000 }, () => {
  it("answers a save once its list shows it, as the server saved it, never what was there before", async () => {
    const opened = await openedApp(sharedApp);
    const api = apiOf(opened.release);
    const { rename } = sharedOf(opened);
    const { client: writer } = clientFor(opened);
    const id = await writer.mutation(api.create, { title: "Draft" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const list = reading(client, api.list, pageArgs);
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Draft"]);
    });
    network.holdPushes();

    const answered = { yet: false };
    const saved = (async () => {
      await client.mutation(rename, { id, title: "  Paid  " });
      answered.yet = true;
      // What code after `await` sees.
      return shown(list.now());
    })();
    // Core's result with the rename is on its way to the page.
    await until(() => network.heldPushes() > 0);
    const answeredBeforeThePush = answered.yet;
    network.releasePushes();
    const shownWhenSaved = await saved;

    const seen = list.seen().map(titlesIn);
    const savedAt = seen.findIndex((each) => each?.[0] === "Paid");
    expect({
      answeredBeforeThePush,
      shownWhenSaved,
      afterwards: seen.slice(savedAt),
    }).toStrictEqual({
      answeredBeforeThePush: false,
      shownWhenSaved: ["Paid"],
      afterwards: seen.slice(savedAt).map(() => ["Paid"]),
    });
  });

  it("answers two quick saves each once the list shows it", async () => {
    const opened = await openedApp(sharedApp);
    const api = apiOf(opened.release);
    const { rename } = sharedOf(opened);
    const { client: writer } = clientFor(opened);
    const one = await writer.mutation(api.create, { title: "One" });
    const two = await writer.mutation(api.create, { title: "Two" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const list = reading(client, api.list, pageArgs);
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Two", "One"]);
    });
    network.holdPushes();

    const save = async (id: Id<"notes">, title: string) => {
      await client.mutation(rename, { id, title });
      return shown(list.now());
    };
    const first = save(one, "First");
    const second = save(two, "Second");
    await until(() => network.heldPushes() > 0);
    network.releasePushes();
    const [atFirst, atSecond] = await Promise.all([first, second]);

    expect({
      first: atFirst?.includes("First"),
      second: atSecond?.includes("Second"),
    }).toStrictEqual({ first: true, second: true });
  });

  it("answers at once a save no list on the page reads, and one whose list the page stops following while it waits", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    // Who calls: read from the organization, which no save moves.
    const user = reading(client, { name: "people.user" }, {});
    await eventually(() => {
      expect(user.now().value).toBeDefined();
    });
    network.holdPushes();

    // Nothing the page follows reads the notes.
    await client.mutation(api.create, { title: "Unread" });
    const list = reading(client, api.list, pageArgs);
    // Followed while pushes wait: its first result is held too.
    network.releasePushes();
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Unread"]);
    });
    network.holdPushes();
    const saved = client.mutation(api.create, { title: "Left" });
    await until(() => network.heldPushes() > 0);
    // The page moves on before it took the list with the new note.
    list.stop();
    await saved;
    network.releasePushes();

    const { client: reader } = clientFor(opened);
    await expect(titles(reader, api)).resolves.toStrictEqual([
      "Left",
      "Unread",
    ]);
  });

  it("answers a save while its list waits for the person's budget to read it, and shows the change once it is read", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const reads = testReads(opened);
    await eventually(() => {
      expect(reads.pushed).toHaveLength(1);
    });
    reads.state.budget.open = false;
    reads.state.value = "after";

    const { client } = clientFor(opened);
    await client.mutation(api.create, { title: "New" });
    await reads.settled();
    const pushedWhenSettled = reads.pushed.length;
    reads.state.budget.open = true;

    await eventually(() => {
      expect(reads.pushed.at(-1)).toStrictEqual({ ok: true, value: "after" });
    });
    await reads.subscription.release();
    expect(pushedWhenSettled).toBe(1);
  });

  it("reads a list again for a save the store never told it of, and answers once the page took it", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened);
    await client.mutation(api.create, { title: "Before" });
    const reads = testReads(opened);
    await eventually(() => {
      expect(reads.pushed).toHaveLength(1);
    });

    // A commit no watch hears of.
    reads.state.value = "after";
    await silentlyRetitle(opened, "Silent");
    await reads.settled();
    const pushedWhenSettled = [...reads.pushed];
    await reads.subscription.release();

    expect(pushedWhenSettled).toStrictEqual([
      { ok: true, value: "before" },
      { ok: true, value: "after" },
    ]);
  });

  it("waits for the list read again when its push was dropped on its way for the person's changed roles, and answers once the page took that one", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const reads = testReads(opened);
    await eventually(() => {
      expect(reads.pushed).toHaveLength(1);
    });
    reads.state.value = "after";
    const gate = reads.holdNextPushAtGate();

    const { client } = clientFor(opened);
    await client.mutation(api.create, { title: "New" });
    const settled = (async () => {
      await reads.settled();
      return [...reads.pushed];
    })();
    await until(gate.waiting);
    // The person's roles change while the push waits at its gate, as a
    // revocation landing then does: the push is dropped, and the list
    // read again under the new.
    reads.state.roles = "user";
    gate.roles("user");
    const pushedWhenSettled = await settled;
    await reads.subscription.release();

    expect(pushedWhenSettled).toStrictEqual([
      { ok: true, value: "before" },
      { ok: true, value: "after" },
    ]);
  });

  it("answers at once past the saves one connection may keep waiting, for a page that takes no pushes", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const reads = testReads(opened);
    await eventually(() => {
      expect(reads.pushed).toHaveLength(1);
    });
    // The page takes no push from now on.
    const taking = Promise.withResolvers<null>();
    reads.state.taking = taking.promise;
    reads.state.value = "after";
    const { client } = clientFor(opened);
    await client.mutation(api.create, { title: "New" });
    await until(() => reads.pushed.length === 2);

    const { burst } = pageLimits.requests;
    const commit = await reads.committed();
    const answered = { count: 0 };
    const waiting = Array.from({ length: burst }, async () => {
      await reads.settled(commit);
      answered.count += 1;
    });
    // One past them answers at once.
    await reads.settled(commit);
    const answeredPastTheBound = answered.count;
    taking.resolve(null);
    await Promise.all(waiting);
    await reads.subscription.release();

    expect({ answeredPastTheBound, answered: answered.count }).toStrictEqual({
      answeredPastTheBound: 0,
      answered: burst,
    });
  });

  it("refuses a save's answer once the page's version is turned off while the save waits for its list, keeping the save", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const list = reading(client, api.list, pageArgs);
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual([]);
    });
    // A newer version is current; the page still runs the first.
    const { version } = await commitApp(
      opened.builder.api,
      opened.app,
      withFiles(notesFiles, {
        "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}\n// The second.\n`,
      })
    );
    await makeLive(env, await opened.builder.api.whoami(), opened.app, version);
    // An ordinary save still answers.
    const first = await client.mutation(api.create, { title: "First" });
    network.holdPushes();

    const saved = (async () => {
      try {
        return await client.mutation(api.create, { title: "Kept" });
      } catch (error) {
        return error;
      }
    })();
    // Committed: core waits for the page to take its list.
    await until(() => network.heldPushes() > 0);
    await revokeRelease(
      env,
      await actingAs("admin"),
      { app: appIdSchema.parse(opened.app), version: 1 },
      "Leaks data"
    );
    network.releasePushes();
    const answer = await saved;

    // What the App holds, read on the version current now.
    const { lease } = await opened.builder.api.pages.open(opened.app);
    const reader = new GraspClient(
      pageTransport({ ...opened, lease }, opened.pages)
    );
    expect({
      first: typeof first,
      answer: answer instanceof GraspError ? answer.code : answer,
      stored: await titles(reader, api),
    }).toStrictEqual({
      first: "string",
      answer: "page.revoked",
      stored: ["Kept", "First"],
    });
  });

  it("completes a save whose connection drops while core waits for the page to take its list, on the connection made again, saving it once", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const first = await openRpc(opened.cookie);
    const connections = { made: 1 };
    const network = slowNetwork(
      pageTransport(opened, first.core.authenticate().pages, async () => {
        connections.made += 1;
        const { core } = await openRpc(opened.cookie);
        return { pages: core.authenticate().pages };
      })
    );
    const client = new GraspClient(network.transport);
    const list = reading(client, api.list, pageArgs);
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual([]);
    });
    network.holdPushes();

    const saved = client.mutation(api.create, { title: "Eggs" });
    // Committed: core waits for the page to take the list with it.
    await until(() => network.heldPushes() > 0);
    first.socket.close();
    network.releasePushes();
    await saved;

    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Eggs"]);
    });
    const { client: reader } = clientFor(opened);
    expect({
      connections: connections.made,
      stored: await titles(reader, api),
    }).toStrictEqual({ connections: 2, stored: ["Eggs"] });
  });

  it("answers a save once the page shows it though someone else's save lands in between, waiting for nothing of theirs", async () => {
    const opened = await openedApp(sharedApp);
    const { tasks, addTask } = sharedOf(opened);
    const { client: theirs } = await memberOf(opened);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const list = reading(client, tasks, {});
    await eventually(() => {
      expect(list.now().value).toStrictEqual([]);
    });
    network.holdPushes();

    const answered = { yet: false };
    const saved = (async () => {
      await client.mutation(addTask, { title: "Mine" });
      answered.yet = true;
      return taskTitles(list.now().value);
    })();
    await until(() => network.heldPushes() === 1);
    // Theirs lands while the page has yet to take the list with mine.
    await theirs.mutation(addTask, { title: "Theirs" });
    const answeredBeforeMine = answered.yet;
    network.releaseOldestPush();
    const shownWhenSaved = await saved;
    network.releasePushes();

    await eventually(() => {
      expect(taskTitles(list.now().value)).toStrictEqual(["Mine", "Theirs"]);
    });
    expect({ answeredBeforeMine, shownWhenSaved }).toStrictEqual({
      answeredBeforeMine: false,
      shownWhenSaved: ["Mine"],
    });
  });
});
