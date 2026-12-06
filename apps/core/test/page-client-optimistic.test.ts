import type { FunctionReference, Id } from "@grasp-os/runtime/app";
import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import { GraspError } from "@grasp-os/runtime/page";
import type { OptimisticLocalStore } from "@grasp-os/runtime/react";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { pastAccessRecheck } from "./apps.ts";
import { apiOf, referenceTo } from "./notes-client-app.ts";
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
  slowNetwork,
  storeObjectOf,
  titlesOf,
  until,
  withSecrets,
} from "./page-client.ts";

// Optimistic updates (client-optimistic.ts): a mutation call's update
// shows on the person's own page at once, over core's results, through
// the real client, core's connection and the store.
// It stays until the mutation settles, which core answers only once the
// page took the push of each query its commit changed, and goes at once
// when the mutation fails or access ends. The network between page and
// core is the test's: it holds pushes and answers to deliver them in the
// order a case needs, never by time.

mockSessionIdp();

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
  it("shows a new note at once and keeps it until core answers, which it does once the page took the push that includes it, never showing the list without it", async () => {
    const opened = await openedApp();
    const api = apiOf(opened.release);
    const network = slowNetwork(pageTransport(opened, opened.pages));
    const { client, list } = await listedOver(opened, network);
    network.holdPushes();

    const answered = { yet: false };
    const saved = (async () => {
      const made = await client.mutation(
        api.create,
        { title: "Milk" },
        { optimisticUpdate: addFirst(api) }
      );
      answered.yet = true;
      return made;
    })();
    // At once, before anything reached core.
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    // Core's result that includes the note is on its way, and core holds
    // its answer until the page takes it: the guess stays.
    await until(() => network.heldPushes() > 0);
    const answeredBeforeThePush = answered.yet;
    expect(shown(list.now())).toStrictEqual(["Milk"]);
    network.releasePushes();
    const id = await saved;

    expect({
      answeredBeforeThePush,
      ids: idsIn(list.now().value),
      // Every view the page was told of since its first result.
      seen: list.seen().slice(1).map(titlesIn),
    }).toStrictEqual({
      answeredBeforeThePush: false,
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

  it("shows three new notes at once, keeps all three through every answer, and sends them one after another in the order made", async () => {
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
    const viewsBefore = list.seen().length;
    const sentEachTime: number[] = [];
    for (let answer = 0; answer < 3; answer += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after the other
      await until(() => network.heldAnswers() === 1);
      sentEachTime.push(network.heldAnswers());
      network.releaseAnswer(0);
    }
    await Promise.all(created);

    expect({
      shownAtOnce,
      sentEachTime,
      // Every view between the first answer and the last, and after it.
      views: list.seen().slice(viewsBefore).map(titlesIn),
      guesses: idsIn(list.now().value).filter((id) => id.startsWith("guess:")),
    }).toStrictEqual({
      shownAtOnce: ["Three", "Two", "One"],
      sentEachTime: [1, 1, 1],
      views: list
        .seen()
        .slice(viewsBefore)
        .map(() => ["Three", "Two", "One"]),
      guesses: [],
    });
  });

  it("drops a guess core doesn't agree with as its mutation settles, though the result stays the same, and tells nobody else", async () => {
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
    const saved = client.mutation(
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
    await saved;
    expect(note.now().value).toMatchObject({ title: "Kept" });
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

  it("shows a query's refusal at once, though a guess over it waits for its answer", async () => {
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
    ]);
    expect(list.now().value).toStrictEqual([{ text: "Mine" }]);
    await until(() => network.heldAnswers() === 1);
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
    await saved;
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
