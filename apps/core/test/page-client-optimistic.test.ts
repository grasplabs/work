import type { Id } from "@grasp-os/runtime/app";
import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import type { ClientTransport } from "@grasp-os/runtime/host";
import { GraspError } from "@grasp-os/runtime/page";
import type { OptimisticLocalStore } from "@grasp-os/runtime/react";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { apiOf } from "./notes-client-app.ts";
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
  reading,
  requestOf,
  shown,
  titlesOf,
  until,
} from "./page-client.ts";

// Optimistic updates (client-optimistic.ts): a mutation call's update
// shows on the person's own page at once, over core's results, through
// the real client, core's function route, its connection and the store.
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
  const losses: (() => void)[] = [];
  const holding = { pushes: false, answers: false };
  return {
    transport: {
      call: async (request: string) => {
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
    heldAnswers: () => answers.length,
    /** Delivers the held answer at `index`, in the order they came. */
    releaseAnswer: (index: number) => {
      const [deliver] = answers.splice(index, 1);
      deliver?.();
    },
  };
};

const pageArgs = { pagination: { pageSize: 10 } };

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

/** The titles of a list value as the page saw it. */
const titlesIn = (value: unknown) => shown({ value, error: undefined });

/** The IDs of the notes a list value holds. */
const idsIn = (value: unknown): string[] =>
  z
    .object({ items: z.array(z.object({ _id: z.string() })) })
    .parse(value)
    .items.map((note) => note._id);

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
    const id = await saved;
    // Core answered; its result that includes the note is still on its
    // way: the guess stays.
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    await until(() => network.heldPushes() > 0);
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    network.releasePushes();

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

  it("keeps several in flight in the order they were sent, whichever core answers first", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();
    network.holdPushes();

    const first = client.mutation(
      api.create,
      { title: "One" },
      { optimisticUpdate: addFirst(api) }
    );
    await until(() => network.heldAnswers() === 1);
    const second = client.mutation(
      api.create,
      { title: "Two" },
      { optimisticUpdate: addFirst(api) }
    );
    expect(shown(list.now())).toStrictEqual(["Two", "One"]);
    await until(() => network.heldAnswers() === 2);
    // The second answers first: both guesses stay, in their order.
    network.releaseAnswer(1);
    await second;
    expect(shown(list.now())).toStrictEqual(["Two", "One"]);
    network.releaseAnswer(0);
    await first;
    expect(shown(list.now())).toStrictEqual(["Two", "One"]);
    network.releasePushes();

    await eventually(() => {
      expect(
        idsIn(list.now().value).filter((id) => id.startsWith("guess:"))
      ).toStrictEqual([]);
    });
    expect({
      shown: shown(list.now()),
      seen: list.seen().slice(1).map(titlesIn),
    }).toStrictEqual({
      shown: ["Two", "One"],
      seen: [
        ["One"],
        ...list
          .seen()
          .slice(2)
          .map(() => ["Two", "One"]),
      ],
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
    await client.mutation(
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
    expect(note.now().value).toMatchObject({ title: "Wrong" });
    await eventually(() => {
      expect(note.now().value).toMatchObject({ title: "Kept" });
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

    await client.mutation(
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
    expect(titles()).toStrictEqual(["Final"]);
  });

  it("keeps a guess through a lost connection, and drops it with the first result of the subscription that follows again", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const id = await client.mutation(
      api.create,
      { title: "Eggs" },
      { optimisticUpdate: addFirst(api) }
    );
    network.loseConnection();
    expect(shown(list.now())).toStrictEqual(["Eggs"]);

    await eventually(() => {
      expect(idsIn(list.now().value)).toStrictEqual([id]);
    });
    expect(list.seen().slice(1).map(titlesIn)).toStrictEqual(
      list
        .seen()
        .slice(1)
        .map(() => ["Eggs"])
    );
  });

  it("leaves a query nobody shows alone, and a page that stopped showing one reads core's result afresh", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdAnswers();

    const saved = client.mutation(
      api.create,
      { title: "Tea" },
      { optimisticUpdate: addFirst(api) }
    );
    expect(shown(list.now())).toStrictEqual(["Tea"]);
    // The page moves on before core answers.
    list.stop();
    await until(() => network.heldAnswers() === 1);
    network.releaseAnswer(0);
    const id = await saved;

    const again = reading(client, api.list, pageArgs);
    await eventually(() => {
      expect(idsIn(again.now().value)).toStrictEqual([id]);
    });
  });

  it("drops every guess when the person's access ends while the mutation is in flight", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const { member, them, lease } = await memberOf(opened);
    const network = slowNetwork(
      pageTransport(
        { ...opened, lease, cookie: member.session, userId: member.userId },
        member.api.pages
      )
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
