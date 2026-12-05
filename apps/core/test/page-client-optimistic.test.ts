import type { FunctionReference, Id } from "@grasp-os/runtime/app";
import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import type { ClientTransport } from "@grasp-os/runtime/host";
import { GraspError } from "@grasp-os/runtime/page";
import type { OptimisticLocalStore } from "@grasp-os/runtime/react";
import { storeIdSchema } from "@grasp-os/shared/ids";
import { querySubscriptionLimits } from "@grasp-os/shared/pages";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { RpcStub } from "capnweb";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { QuerySubscriptions } from "../src/query-subscriptions.ts";
import { definedWith, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { pastAccessRecheck } from "./apps.ts";
import { apiOf, notesFiles, referenceTo } from "./notes-client-app.ts";
import type { Note } from "./notes-client-app.ts";
import type { Opened } from "./page-client.ts";
import {
  clientFor,
  eventually,
  memberOf,
  mockSessionIdp,
  openedApp,
  pageFollower,
  pageTransport,
  personApi,
  reading,
  requestOf,
  shown,
  storeObjectOf,
  titlesOf,
  until,
  withSecrets,
} from "./page-client.ts";

// Optimistic updates (client-optimistic.ts): a mutation call's update
// shows on the person's own page at once, over core's results, through
// the real client, core's connection and the store.
// It stays until core's result of each query it changed includes the
// commit, by the generations the answer and the push name, and goes at
// once when the mutation fails or access ends. The network between page
// and core is the test's: it holds pushes and answers to deliver them in
// the order a case needs, never by time.

mockSessionIdp();

/**
 * The page's network, which holds core's pushes or answers while asked
 * to, and delivers them when told; and lets go of a subscription as a
 * lost connection does.
 */
const slowNetwork = (transport: ClientTransport) => {
  const pushes: (() => void)[] = [];
  const answers: (() => void)[] = [];
  const requests: (() => void)[] = [];
  const losses: (() => void)[] = [];
  const holding = { pushes: false, answers: false, requests: false };
  let calls = 0;
  let delivered = 0;
  let loseAnswer = false;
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
        if (loseAnswer) {
          // Core answered; the page never hears it.
          loseAnswer = false;
          return {};
        }
        if (holding.answers) {
          const { promise, resolve } = Promise.withResolvers<null>();
          answers.push(() => {
            resolve(null);
          });
          await promise;
        }
        delivered += 1;
        return answer;
      },
      watch: async (request, onSnapshot, onLost) => {
        const handle = await transport.watch(
          request,
          (push) => {
            if (holding.pushes) {
              pushes.push(() => {
                onSnapshot(push);
              });
            } else {
              onSnapshot(push);
            }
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
      for (const deliver of pushes.splice(0)) {
        deliver();
      }
    },
    /** Drops what it holds and lets go of every subscription. */
    loseConnection: () => {
      holding.pushes = false;
      pushes.splice(0);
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
    /** How many of core's answers reached the page. */
    delivered: () => delivered,
    /** Loses core's answer to the next call on its way to the page. */
    loseNextAnswer: () => {
      loseAnswer = true;
    },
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

const pageArgs = { pagination: { pageSize: 10 } };

/**
 * The Notes App with each note's audit in a table its members write but
 * only its builders read, deleted with the note (`logged`).
 */
const withAudits = (): TestApp =>
  withFiles(
    definedWith(notesFiles, {
      op: "addTable",
      name: "audits",
      fields: { note: 'v.id("notes", { onDelete: "cascade" })' },
      access: { read: "appBuilders", write: "appMembers" },
    }),
    {
      "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}
export const audit = mutation({
  args: { note: v.id("notes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("audits", { note: args.note });
    return null;
  },
});

export const logged = mutation({
  args: { title: v.string() },
  returns: v.id("notes"),
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("notes", { title: args.title });
    await ctx.db.insert("audits", { note: id });
    return id;
  },
});
`,
    }
  );

/** A note as an optimistic update guesses one, before core named it. */
const guessed = (title: string): Note => ({
  // SAFETY: a placeholder the page alone shows; core's push replaces it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  _id: `guess:${title}` as Id<"notes">,
  _createdAt: 0,
  _updatedAt: 0,
  _ownerId: "",
  title,
  body: "",
});

/** An update that puts a guessed note with `title` first in the list. */
const addFirst =
  (api: ReturnType<typeof apiOf>) =>
  (localStore: OptimisticLocalStore, { title }: { title: string }): void => {
    const page = localStore.getQuery(api.list, pageArgs);
    if (page !== undefined) {
      localStore.setQuery(api.list, pageArgs, {
        ...page,
        items: [guessed(title), ...page.items],
      });
    }
  };

/** An update that shows the note `id` with the edit's title. */
const retitled =
  (api: ReturnType<typeof apiOf>, id: Id<"notes">) =>
  (localStore: OptimisticLocalStore, { title }: { title: string }): void => {
    const shownNote = localStore.getQuery(api.get, { id });
    if (shownNote) {
      localStore.setQuery(api.get, { id }, { ...shownNote, title });
    }
  };

/** The titles of a list value as the page saw it. */
const titlesIn = (value: unknown) => shown({ value, error: undefined });

/** The IDs of the notes a list value holds. */
const idsIn = (value: unknown): string[] =>
  z
    .object({ items: z.array(z.object({ _id: z.string() })) })
    .parse(value)
    .items.map((note) => note._id);

/** An injected live query's request, by its arguments. */
const requestFor = (args: Record<string, number>): string =>
  JSON.stringify({ reference: { name: "q", kind: "query" }, args });

/** The code a call was refused with. */
const codeOf = (error: unknown): string | undefined =>
  error instanceof GraspError ? error.code : undefined;

/** The page's client over `network`, and the notes list it shows. */
const listedOver = async (
  opened: Opened,
  network: ReturnType<typeof slowNetwork>
) => {
  const client = new GraspClient(network.transport);
  const list = reading(client, apiOf(opened.release).list, pageArgs);
  await eventually(() => {
    expect(shown(list.now())).toStrictEqual([]);
  });
  return { client, list };
};

/** Whether `call` settled yet, either way. */
const watched = (call: Promise<unknown>) => {
  let settled = false;
  const done = (async () => {
    try {
      return await call;
    } finally {
      settled = true;
    }
  })();
  return { done, settled: () => settled };
};

describe("optimistic updates", { timeout: 120_000 }, () => {
  it("shows a new note at once and keeps it through core's answer until the push that includes it, never showing the list without it", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const saved = client.mutation(
      api.create,
      { title: "Milk" },
      { optimisticUpdate: addFirst(api) }
    );
    // At once, before anything reached core.
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    // Core answered; its result that includes the note is still on its
    // way: the guess stays.
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    network.releasePushes();
    const id = await saved;

    expect({
      ids: idsIn(list.now().value),
      // Every view the page was told of since its first result.
      seen: list.seen().slice(1).map(titlesIn),
    }).toStrictEqual({
      ids: [id],
      seen: list
        .seen()
        .slice(1)
        .map(() => ["Milk"]),
    });
  });

  it("shows core's results again when the mutation is refused, and its caller gets the refusal as without an update", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);

    const plain = await client
      .mutation(api.create, { title: " " })
      .catch((error: unknown) => error);
    const refused = client.mutation(
      api.create,
      { title: " " },
      { optimisticUpdate: addFirst(api) }
    );
    expect(shown(list.now())).toStrictEqual([" "]);
    const refusal = await refused.catch((error: unknown) => error);

    expect({
      code: codeOf(refusal),
      shown: shown(list.now()),
    }).toStrictEqual({
      code: codeOf(plain),
      shown: [],
    });
  });

  it("waits for the answer when the push that includes the change comes first, never adding it twice", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    const entry = clientInternals(client).entry(api.list, pageArgs);
    network.holdAnswers();

    const saved = client.mutation(
      api.create,
      { title: "Bread" },
      { optimisticUpdate: addFirst(api) }
    );
    // Core's result with the note arrives while its answer is held.
    await until(() => shown(entry.snapshot)?.length === 1);
    expect(shown(list.now())).toStrictEqual(["Bread"]);
    await until(() => network.heldAnswers() === 1);
    network.releaseAnswer(0);
    const id = await saved;

    expect({
      ids: idsIn(list.now().value),
      seen: list.seen().slice(1).map(titlesIn),
    }).toStrictEqual({
      ids: [id],
      seen: list
        .seen()
        .slice(1)
        .map(() => ["Bread"]),
    });
  });

  it("sends two quick edits of one field in the order made, so the last is kept, though the page moved on", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const id = await writer.mutation(api.create, { title: "Draft" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const note = reading(client, api.get, { id });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Draft" });
    });
    network.holdRequests();

    const edits = ["First", "Second"].map(
      async (title) =>
        await client.mutation(
          api.update,
          { id, title, body: "" },
          { optimisticUpdate: retitled(api, id) }
        )
    );
    const shownAtOnce = note.now().value;
    // The page moves on; what it sent goes on.
    note.stop();
    // Each time, the newest call waiting goes to core first: only the
    // order the client sends them in keeps the last edit last.
    const sentAtOnce: number[] = [];
    for (let call = 0; call < 2; call += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      await until(() => network.heldRequests() > 0);
      sentAtOnce.push(network.heldRequests());
      network.releaseNewestRequest();
    }
    await Promise.all(edits);

    expect({
      shownAtOnce,
      sentAtOnce,
      stored: await writer.query(api.get, { id }),
    }).toMatchObject({
      shownAtOnce: { title: "Second" },
      sentAtOnce: [1, 1],
      stored: { title: "Second" },
    });
  });

  it("sends an edit queued behind one that fails, and shows it", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const id = await writer.mutation(api.create, { title: "Draft" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const note = reading(client, api.get, { id });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Draft" });
    });
    network.holdAnswers();

    const edit = async (title: string) =>
      await client.mutation(
        api.update,
        { id, title, body: "" },
        { optimisticUpdate: retitled(api, id) }
      );
    // A title the App refuses, and a good one queued behind it.
    const refusedEdit = Promise.allSettled([edit(" ")]);
    const keptEdit = edit("Kept");
    await until(() => network.heldAnswers() === 1);
    network.releaseAnswer(0);
    await until(() => network.heldAnswers() === 1);
    network.releaseAnswer(0);
    const [refused] = await refusedEdit;
    await keptEdit;

    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Kept" });
    });
    expect({
      refused: refused?.status,
      stored: await writer.query(api.get, { id }),
    }).toMatchObject({
      refused: "rejected",
      stored: { title: "Kept" },
    });
  });

  it("never sends a mutation cancelled while it waits its turn, and says it wasn't sent", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();
    const cancel = new AbortController();

    const first = client.mutation(
      api.create,
      { title: "One" },
      { optimisticUpdate: addFirst(api) }
    );
    const waiting = Promise.allSettled([
      client.mutation(
        api.create,
        { title: "Cancelled" },
        { optimisticUpdate: addFirst(api), signal: cancel.signal }
      ),
    ]);
    await until(() => network.heldAnswers() === 1);
    cancel.abort();
    const [cancelled] = await waiting;
    // Its guess is gone at once, while the first is still in flight.
    const shownWhileFirstWaits = shown(list.now());
    network.releaseAnswer(0);
    await first;
    // One made after it goes next, with nothing sent in between.
    const third = client.mutation(
      api.create,
      { title: "Three" },
      { optimisticUpdate: addFirst(api) }
    );
    await until(() => network.heldAnswers() === 1);
    const calls = network.calls();
    network.releaseAnswer(0);
    await third;

    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Three", "One"]);
    });
    expect({
      shownWhileFirstWaits,
      cancelled:
        cancelled?.status === "rejected"
          ? {
              code: codeOf(cancelled.reason),
              details: z
                .object({ details: z.unknown() })
                .safeParse(cancelled.reason).data?.details,
            }
          : cancelled?.status,
      calls,
    }).toStrictEqual({
      shownWhileFirstWaits: ["One"],
      cancelled: { code: "submission.cancelled", details: { sent: false } },
      calls: 2,
    });
  });

  it("runs an update again with what was sent, though the page changed its arguments since", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();

    const args = { title: "Original" };
    const first = client.mutation(api.create, args, {
      optimisticUpdate: addFirst(api),
    });
    args.title = "Changed";
    // Another update runs every one held again.
    const second = client.mutation(
      api.create,
      { title: "Second" },
      { optimisticUpdate: addFirst(api) }
    );
    const shownAgain = shown(list.now());
    for (let answer = 0; answer < 2; answer += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other
      await until(() => network.heldAnswers() === 1);
      network.releaseAnswer(0);
    }
    await Promise.all([first, second]);

    expect(shownAgain).toStrictEqual(["Second", "Original"]);
  });

  it("shows three new notes at once, and sends them one after another in the order made", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();

    const created = ["One", "Two", "Three"].map(
      async (title) =>
        await client.mutation(
          api.create,
          { title },
          { optimisticUpdate: addFirst(api) }
        )
    );
    const shownAtOnce = shown(list.now());
    const sentEachTime: number[] = [];
    for (let answer = 0; answer < 3; answer += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other
      await until(() => network.heldAnswers() === 1);
      sentEachTime.push(network.heldAnswers());
      network.releaseAnswer(0);
    }
    await Promise.all(created);

    await eventually(() => {
      expect(
        idsIn(list.now().value).filter((id) => id.startsWith("guess:"))
      ).toStrictEqual([]);
    });
    expect({
      shownAtOnce,
      sentEachTime,
      shown: shown(list.now()),
    }).toStrictEqual({
      shownAtOnce: ["Three", "Two", "One"],
      sentEachTime: [1, 1, 1],
      shown: ["Three", "Two", "One"],
    });
  });

  it("drops a guess core doesn't agree with once core reads the query again, though its result stays the same, and tells nobody else", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const kept = await writer.mutation(api.create, { title: "Kept" });
    const other = await writer.mutation(api.create, { title: "Other" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const note = reading(client, api.get, { id: kept });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Kept" });
    });
    // Someone else's page follows their own list: the write below changes
    // nothing they read, and must not reach them.
    const { member, lease, client: theirs } = await memberOf(opened);
    const follower = pageFollower();
    await member.api.pages
      .frame(opened.app, lease)
      .watchQuery(requestOf(api.list, { pagination: {} }), follower.callback);
    await eventually(() => {
      expect(follower.received.map(titlesOf)).toStrictEqual([[]]);
    });

    // Renames another note, guessing (wrongly) that this one changes.
    const renamed = client.mutation(
      api.update,
      { id: other, title: "Renamed", body: "" },
      {
        optimisticUpdate: (localStore) => {
          const shownNote = localStore.getQuery(api.get, { id: kept });
          if (shownNote) {
            localStore.setQuery(
              api.get,
              { id: kept },
              { ...shownNote, title: "Wrong" }
            );
          }
        },
      }
    );
    const guessedAtOnce = note.now().value;
    await renamed;
    expect({ guessedAtOnce, settled: note.now().value }).toMatchObject({
      guessedAtOnce: { title: "Wrong" },
      settled: { title: "Kept" },
    });
    // A visible change of their own comes after it: theirs is the only
    // push since their first.
    await theirs.mutation(api.create, { title: "Theirs" });
    await eventually(() => {
      expect(follower.received.map(titlesOf)).toStrictEqual([[], ["Theirs"]]);
    });
  });

  it("follows edits of a paginated list's pages, through `getAllQueries`", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const id = await writer.mutation(api.create, { title: "Draft" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const internals = clientInternals(client);
    const pager = internals.pager(api.list, {}, 10);
    internals.subscribePager(pager, () => {
      // Read when the test looks.
    });
    const titles = () =>
      z
        .array(z.object({ title: z.string() }))
        .parse(pager.snapshot.view.items)
        .map((item) => item.title);
    await eventually(() => {
      expect(titles()).toStrictEqual(["Draft"]);
    });
    network.holdPushes();

    const saved = client.mutation(
      api.update,
      { id, title: "Final", body: "" },
      {
        optimisticUpdate: (localStore, { title }) => {
          for (const { args, value } of localStore.getAllQueries(api.list)) {
            if (value !== undefined) {
              localStore.setQuery(api.list, args, {
                ...value,
                items: value.items.map((item) =>
                  item._id === id ? { ...item, title } : item
                ),
              });
            }
          }
        },
      }
    );
    expect(titles()).toStrictEqual(["Final"]);
    await until(() => network.heldPushes() > 0);
    network.releasePushes();
    await saved;
    expect(titles()).toStrictEqual(["Final"]);
    // The guess is gone: a change made elsewhere since shows as it is.
    await writer.mutation(api.update, { id, title: "Later", body: "" });
    await eventually(() => {
      expect(titles()).toStrictEqual(["Later"]);
    });
  });

  it("keeps a guess through a lost connection, and drops it with the first result of the subscription that follows again", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const saved = client.mutation(
      api.create,
      { title: "Eggs" },
      { optimisticUpdate: addFirst(api) }
    );
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    network.loseConnection();
    expect(shown(list.now())).toStrictEqual(["Eggs"]);

    // Its call settles with the first result of the new subscription.
    const id = await saved;
    expect(idsIn(list.now().value)).toStrictEqual([id]);
    expect(list.seen().slice(1).map(titlesIn)).toStrictEqual(
      list
        .seen()
        .slice(1)
        .map(() => ["Eggs"])
    );
  });

  it("leaves a query nobody shows alone: a page that shows it again sees core's result, never a guess", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const kept = await writer.mutation(api.create, { title: "Kept" });
    const other = await writer.mutation(api.create, { title: "Other" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const note = reading(client, api.get, { id: kept });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Kept" });
    });
    // The page moves on, keeping the note cached for a while.
    note.stop();
    await scheduler.wait(0);
    network.holdAnswers();

    const saved = client.mutation(
      api.update,
      { id: other, title: "Renamed", body: "" },
      {
        // A guess of the note whatever the page shows of it.
        optimisticUpdate: (localStore) => {
          localStore.setQuery(
            api.get,
            { id: kept },
            {
              ...guessed("Guess"),
              _id: kept,
            }
          );
        },
      }
    );
    await until(() => network.heldAnswers() === 1);
    network.releaseAnswer(0);
    await saved;

    const again = reading(client, api.get, { id: kept });
    const firstShown = again.now().value;
    await eventually(() => {
      expect(again.now().value).toMatchObject({ title: "Kept" });
    });
    expect({
      firstShown,
      guesses: again
        .seen()
        .filter((value) => JSON.stringify(value).includes("Guess")),
    }).toStrictEqual({ firstShown: undefined, guesses: [] });
  });

  it("drops a guess once its mutation answers when the query it changed reads nothing a write moves", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    // Who calls: read from the organization, not the App's store.
    const whoCalls: FunctionReference<
      "query",
      "public",
      Record<never, never>,
      { name: string }
    > = { name: "people.user" };
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const user = reading(client, whoCalls, {});
    await eventually(() => {
      expect(user.now().value).toBeDefined();
    });
    const { name } = z.object({ name: z.string() }).parse(user.now().value);

    const saved = client.mutation(
      api.create,
      { title: "New" },
      {
        optimisticUpdate: (localStore) => {
          const shownUser = localStore.getQuery(whoCalls);
          if (shownUser !== undefined) {
            localStore.setQuery(whoCalls, {}, { ...shownUser, name: "Guess" });
          }
        },
      }
    );
    expect(user.now().value).toMatchObject({ name: "Guess" });
    await saved;

    expect(user.now().value).toMatchObject({ name });
  });

  it("shows a query's refusal at once, though a guess over it waits for its answer, and settles calls waiting for that query", async () => {
    const opened = await openedApp(withSecrets());
    const member = await personApi("builder");
    const them = { type: "person", id: member.userId } as const;
    await opened.builder.api.apps.members.add(opened.app, {
      ...them,
      role: "builder",
    });
    const { lease } = await member.api.pages.open(opened.app);
    const secrets = referenceTo<
      Record<never, never>,
      { text: string }[],
      "query"
    >(opened.release, "notes.secrets");
    const tell = referenceTo<{ text: string }, string, "mutation">(
      opened.release,
      "notes.tell"
    );
    const network = slowNetwork(
      pageTransport({ ...opened, lease }, member.api.pages)
    );
    const client = new GraspClient(network.transport);
    const list = reading(client, secrets, {});
    await eventually(() => {
      expect(list.now().value).toStrictEqual([]);
    });
    network.holdAnswers();

    const saved = Promise.allSettled([
      client.mutation(
        tell,
        { text: "Mine" },
        {
          optimisticUpdate: (localStore) => {
            const shownSecrets = localStore.getQuery(secrets);
            if (shownSecrets !== undefined) {
              localStore.setQuery(secrets, {}, [
                ...shownSecrets,
                { text: "Mine" },
              ]);
            }
          },
        }
      ),
      client.mutation(tell, { text: "Plain" }),
    ]);
    expect(list.now().value).toStrictEqual([{ text: "Mine" }]);
    await until(() => network.heldAnswers() === 2);
    // Only a user now: the secrets aren't theirs to read.
    await opened.builder.api.apps.members.add(opened.app, {
      ...them,
      role: "user",
    });
    await pastAccessRecheck(async () => {
      await eventually(() => {
        expect(list.now().error).toBeDefined();
      });
    });
    network.releaseAnswer(0);
    network.releaseAnswer(0);
    const outcomes = await saved;
    expect(outcomes.map(({ status }) => status)).toStrictEqual([
      "fulfilled",
      "fulfilled",
    ]);
  });

  it("tells a page that fell behind its connection's bound that its own write was read, once it catches up", async () => {
    const opened = await openedApp(withAudits());
    const storeId = storeIdSchema.parse(opened.release.store?.storeId);
    const store = storeObjectOf(opened);
    const { client } = clientFor(opened);
    const note = await client.mutation(apiOf(opened.release).create, {
      title: "Kept",
    });
    const audit = referenceTo<{ note: string }, null, "mutation">(
      opened.release,
      "notes.audit"
    );
    const reader = { userId: opened.userId };
    // Six queries whose pushes fill what a connection may have unsent but
    // for a few bytes, less than a push of generations alone; and the kept
    // one, which alone reads the audits too.
    const notesAt = await store.generations(storeId, ["notes"]);
    const pushBytes = (value: string) =>
      JSON.stringify({
        revision: 1,
        result: { ok: true, value },
        generations: notesAt,
      }).length;
    const room = querySubscriptionLimits.unsentBytes - 10;
    const filler = (index: number) => {
      const size = Math.floor(room / 6) - pushBytes("");
      const extra = index === 6 ? room - 6 * (size + pushBytes("")) : 0;
      return "x".repeat(size + extra);
    };
    let keptReads = 0;
    const queries = new QuerySubscriptions<typeof reader>(env, {
      check: async () => await Promise.resolve(reader),
      access: async () =>
        await Promise.resolve({ access: "open" as const, roles: "builder" }),
      admit: async () => await Promise.resolve(true),
      revocable: false,
      uncached: () => true,
      forget: () => {
        // Each reading is the test's own.
      },
      evaluate: async (_by, _app, _build, request) => {
        const { args } = z
          .object({ args: z.object({ filler: z.number().optional() }) })
          .parse(JSON.parse(request));
        if (args.filler === undefined) {
          keptReads += 1;
        }
        return {
          result: {
            ok: true as const,
            value: args.filler === undefined ? "kept" : filler(args.filler),
          },
          reads: {
            storeId,
            readSet: await store.generations(
              storeId,
              args.filler === undefined ? ["notes", "audits"] : ["notes"]
            ),
          },
        };
      },
    });
    const keptPushes: unknown[] = [];
    const subscriptions = [
      queries.subscribe(
        reader,
        opened.app,
        undefined,
        requestFor({}),
        new RpcStub((push: QuerySnapshotPush) => {
          keptPushes.push(push);
        })
      ),
    ];
    await eventually(() => {
      expect(keptPushes).toHaveLength(1);
    });
    // Pages that take their first push only when let go.
    const letGo = Promise.withResolvers<null>();
    const sizes: number[] = [];
    for (let index = 1; index <= 6; index += 1) {
      subscriptions.push(
        queries.subscribe(
          reader,
          opened.app,
          undefined,
          requestFor({ filler: index }),
          new RpcStub(async (push: QuerySnapshotPush) => {
            sizes.push(JSON.stringify(push).length);
            await letGo.promise;
          })
        )
      );
    }
    await eventually(() => {
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(room);
    });

    // The person's own writes, which leave the kept query's result as it
    // was: told past the connection's bound, so held back. The second
    // writes only what the kept query alone reads, so its read again
    // starts once the read of the first ended, told and all.
    await client.mutation(audit, { note });
    await until(() => keptReads >= 2);
    await client.mutation(audit, { note });
    await until(() => keptReads >= 3);
    letGo.resolve(null);

    await eventually(() => {
      expect(keptPushes.length).toBeGreaterThan(1);
    });
    // Caught up whole: a page that never had the result it was to be
    // told of by generations alone gets it.
    expect(
      z
        .object({ result: z.object({ value: z.string() }) })
        .safeParse(keptPushes.at(-1)).data?.result.value
    ).toBe("kept");
    await Promise.all(
      subscriptions.map(async (subscription) => {
        await subscription.release();
      })
    );
  });

  it("never tells a page a result's generations alone once that result was held back at its gate", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const storeId = storeIdSchema.parse(opened.release.store?.storeId);
    const store = storeObjectOf(opened);
    const { client } = clientFor(opened);
    const reader = { userId: opened.userId };
    // What the query answers; the roles the gate reads, one look of which
    // is held and then answers other roles, as a revocation landing while
    // a push waits at its gate makes it drop that push.
    let value = "first";
    let evaluations = 0;
    let looks = 0;
    let heldLook = 0;
    let admits = 0;
    const heldRoles = Promise.withResolvers<string>();
    let third: Promise<unknown> | undefined;
    const queries = new QuerySubscriptions<typeof reader>(env, {
      check: async () => await Promise.resolve(reader),
      access: async () => {
        looks += 1;
        const roles =
          looks === heldLook
            ? await heldRoles.promise
            : await Promise.resolve("builder");
        return { access: "open" as const, roles };
      },
      // Past the second read a write caused, the budget is spent: no
      // read after it takes the place of what it left pending.
      admit: async () => {
        admits += 1;
        return await Promise.resolve(admits <= 2);
      },
      revocable: false,
      uncached: () => true,
      forget: () => {
        // Each reading is the test's own.
      },
      evaluate: async () => {
        evaluations += 1;
        if (evaluations === 2) {
          // Its push's own look at the gate, after the read's second.
          heldLook = looks + 2;
        }
        if (evaluations === 3) {
          // A write while it is read: once it is pushed, the read that
          // write causes asks for the budget, which shows this one ended.
          third = client.mutation(api.create, { title: "Third" });
        }
        return {
          result: { ok: true as const, value },
          reads: {
            storeId,
            readSet: await store.generations(storeId, ["notes"]),
          },
        };
      },
    });
    const pushed: unknown[] = [];
    const subscription = queries.subscribe(
      reader,
      opened.app,
      undefined,
      requestOf(api.list, { pagination: {} }),
      new RpcStub((push: QuerySnapshotPush) => {
        pushed.push(push);
      })
    );
    await eventually(() => {
      expect(pushed).toHaveLength(1);
    });

    // A new result, whose push waits at its gate.
    value = "second";
    await client.mutation(api.create, { title: "One" });
    await until(() => looks >= heldLook && heldLook > 0);
    // The person's own write, read again the same: what would follow the
    // waiting push as its generations alone.
    await client.mutation(api.create, { title: "Two" });
    await until(() => admits >= 3);
    // The waiting push is dropped at its gate.
    heldRoles.resolve("other");
    await third;

    await eventually(() => {
      expect(
        z
          .object({ result: z.object({ value: z.string() }) })
          .safeParse(pushed.at(-1)).data?.result.value
      ).toBe("second");
    });
    await subscription.release();
  });

  it("names only the tables the writer may read in what a commit moved, never one it only writes or a cascade reached", async () => {
    const opened = await openedApp(withAudits());
    const { member, lease } = await memberOf(opened);
    const transport = pageTransport({ ...opened, lease }, member.api.pages);
    const call = async (name: string, args: unknown) => {
      const answer = await transport.call(
        JSON.stringify({
          reference: { name, kind: "mutation" },
          args,
          idempotencyKey: crypto.randomUUID(),
        })
      );
      return z
        .object({
          result: z.object({ value: z.unknown() }),
          generations: z.record(z.string(), z.number()),
        })
        .parse(answer);
    };

    // A note, and its audit in a table only builders read.
    const logged = await call("notes.logged", { title: "Logged" });
    // Its deletion cascades into the audits.
    const removed = await call("notes.remove", { id: logged.result.value });

    expect({
      logged: Object.keys(logged.generations),
      removed: Object.keys(removed.generations),
    }).toStrictEqual({ logged: ["notes"], removed: ["notes"] });
  });

  it("refuses a resend whose receipt is from a release before, as one whose outcome can't be told", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened);
    await client.mutation(
      api.create,
      { title: "Once" },
      { idempotencyKey: "once" }
    );
    // The receipt as a release before kept it, without what it moved.
    await runInDurableObject(storeObjectOf(opened), (_store, state) => {
      state.storage.sql.exec(
        "UPDATE sdk_mutation_receipts SET outcome = json_remove(outcome, '$.generations') WHERE outcome IS NOT NULL"
      );
    });

    const resent = await client
      .mutation(api.create, { title: "Once" }, { idempotencyKey: "once" })
      .catch((error: unknown) => error);

    expect(codeOf(resent)).toBe("submission.expired");
  });

  it("drops every guess when the person's access ends while the mutation is in flight", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { member, them, lease } = await memberOf(opened);
    const network = slowNetwork(
      pageTransport({ ...opened, lease }, member.api.pages)
    );
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();

    const saved = Promise.allSettled([
      client.mutation(
        api.create,
        { title: "Secret" },
        { optimisticUpdate: addFirst(api) }
      ),
    ]);
    expect(shown(list.now())).toStrictEqual(["Secret"]);
    await until(() => network.heldAnswers() === 1);

    await opened.builder.api.apps.members.remove(opened.app, them);
    await eventually(() => {
      expect(list.now().error).toBeDefined();
    });
    network.releaseAnswer(0);
    await saved;

    // From the fence on, nothing guessed shows again.
    const seen = list.seen().map(titlesIn);
    const fencedAt = seen.findIndex((titles) => !Array.isArray(titles));
    expect(
      seen.slice(fencedAt).filter((titles) => Array.isArray(titles))
    ).toStrictEqual([]);
  });

  it("takes no optimistic update on an action, whose writes it can't follow", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client } = clientFor(opened);

    await expect(
      client.action(
        api.echo,
        {},
        // @ts-expect-error -- an action's call has no optimistic update
        { optimisticUpdate: () => null }
      )
    ).rejects.toThrow(TypeError);
  });
});

describe("a mutation's call", { timeout: 120_000 }, () => {
  it("settles only once the page shows its change, though core answered before the push that includes it", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const saved = watched(client.mutation(api.create, { title: "Milk" }));
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    const answered = { settled: saved.settled(), shown: shown(list.now()) };
    network.releasePushes();
    const id = await saved.done;

    // Right after `await`: the list includes the note, with no wait.
    expect({ answered, ids: idsIn(list.now().value) }).toStrictEqual({
      answered: { settled: false, shown: [] },
      ids: [id],
    });
  });

  it("settles once core read the query again, when its change leaves what the page shows the same", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { client: writer } = clientFor(opened);
    const kept = await writer.mutation(api.create, { title: "Kept" });
    const other = await writer.mutation(api.create, { title: "Other" });
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const note = reading(client, api.get, { id: kept });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Kept" });
    });
    network.holdPushes();

    // A note the page doesn't show, in the table it reads: core reads the
    // shown one again, finds the same, and says so by its generations.
    const saved = watched(
      client.mutation(api.update, { id: other, title: "Renamed", body: "" })
    );
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    const answered = saved.settled();
    network.releasePushes();
    await saved.done;

    expect({ answered, seen: note.seen().length }).toStrictEqual({
      answered: false,
      seen: 1,
    });
  });

  it("settles at its answer when the page shows nothing it changed, and an action at its answer", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    // Who calls: read from the organization, not the App's store.
    const whoCalls: FunctionReference<
      "query",
      "public",
      Record<never, never>,
      { name: string }
    > = { name: "people.user" };
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const client = new GraspClient(network.transport);
    const user = reading(client, whoCalls, {});
    await eventually(() => {
      expect(user.now().value).toBeDefined();
    });
    // Nothing core pushes reaches the page from here on.
    network.holdPushes();

    const id = await client.mutation(api.create, { title: "Unseen" });
    const word = await client.action(api.echo, { word: "done" });

    expect({
      word,
      stored: await client.query(api.get, { id }),
    }).toMatchObject({ word: "done", stored: { title: "Unseen" } });
  });

  it("settles at its answer when it changed only a table the person may not read", async () => {
    const opened = await openedApp(withAudits());
    const api = apiOf(opened.release);
    const { member, lease } = await memberOf(opened);
    const network = slowNetwork(
      pageTransport({ ...opened, lease }, member.api.pages)
    );
    const { client, list } = await listedOver(opened, network);
    const note = await client.mutation(api.create, { title: "Audited" });
    await eventually(() => {
      expect(shown(list.now())).toStrictEqual(["Audited"]);
    });
    const audit = referenceTo<{ note: string }, null, "mutation">(
      opened.release,
      "notes.audit"
    );
    network.holdPushes();

    await client.mutation(audit, { note });

    expect(shown(list.now())).toStrictEqual(["Audited"]);
  });

  it("settles once the page stops showing the query it waits for", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const saved = client.mutation(api.create, { title: "Left" });
    await until(() => network.delivered() === 1);
    // The page moves on before the push that includes the note.
    list.stop();
    const id = await saved;

    await expect(client.query(api.get, { id })).resolves.toMatchObject({
      title: "Left",
    });
  });

  it("settles with the first result of the subscription that follows again, when the connection is lost between its answer and the push", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const saved = watched(client.mutation(api.create, { title: "Eggs" }));
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    const answered = saved.settled();
    network.loseConnection();
    const id = await saved.done;

    expect({ answered, ids: idsIn(list.now().value) }).toStrictEqual({
      answered: false,
      ids: [id],
    });
  });

  it("settles a resend core answers from its receipt once the page shows the change, saved once", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();
    network.loseNextAnswer();

    const saved = watched(client.mutation(api.create, { title: "Once" }));
    // The first answer is lost; the resend under the same key is answered
    // from the receipt, with what the commit moved.
    await until(() => network.delivered() === 1 && network.heldPushes() > 0);
    const answered = { calls: network.calls(), settled: saved.settled() };
    network.releasePushes();
    const id = await saved.done;

    expect({ answered, ids: idsIn(list.now().value) }).toStrictEqual({
      answered: { calls: 2, settled: false },
      ids: [id],
    });
  });
});
