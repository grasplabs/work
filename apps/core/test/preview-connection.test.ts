import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { describe, expect, it, vi } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { livePushes, notesApp, notesFiles } from "./preview-drafts.ts";
import {
  chatWithDraft,
  outcome,
  previewCall,
  refreshed,
  requestFor,
} from "./previews.ts";
import { openRpc, signedInApi } from "./sign-in.ts";

// A builder's preview of an App's draft on their tab's one connection to
// core, as the page has it: the open, the frame's own way to its App, the
// draft's follow and each update of the frame, all on the connection the
// tab signed in on once. Threat model, each tried below:
//
// - Someone who stops building the App while their preview is open keeps
//   hearing the draft's writes, taking its updates, or reading its test
//   data: each is checked again for who builds the App now, as a
//   connection of the preview's own checked it.
// - One tab's preview missing a write another tab of theirs made, or
//   taking the other's frame's updates in place of its own.
// - A page of the release before, which opens its preview on a connection
//   of its own beside its tab's, failing while a deploy reaches everyone:
//   the calls are the same on either connection.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** `person` on a connection of its own: another tab of theirs, or a page's second. */
const reconnected = async (person: Person): Promise<Person> => {
  const { core, closed } = await openRpc(person.session);
  return { ...person, core, closed, api: core.authenticate() };
};

/** What a call answered, or the code of the error it failed with. */
const answer = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    return await promise;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : String(error);
  }
};

/** Whether `push`, a live query's, answered: never a refusal. */
const answered = (push: QuerySnapshotPush | undefined): boolean =>
  typeof push?.result === "object" &&
  push.result !== null &&
  Reflect.get(push.result, "ok") === true;

/** The notes App's server code, its titles marked `marker`. */
const notesServer = (marker: string): string =>
  notesFiles(marker).files["server/notes.ts"] ?? "";

/**
 * A preview as a page runs it, on `person`'s connection `on`: opened,
 * its frame's way to its App, following the draft and a live query of its
 * titles. What it heard of the draft's writes, and of the query.
 */
const previewOn = async (on: Person, app: string) => {
  const opened = await on.api.apps.preview.open(app);
  const { lease } = opened;
  if (lease === undefined) {
    throw new Error("The preview opened with no lease.");
  }
  const heard: number[] = [];
  const followed = { released: false };
  await on.api.drafts.watch(
    { kind: "app", id: app },
    Object.assign(
      (revision: number) => {
        heard.push(revision);
      },
      {
        [Symbol.dispose]: () => {
          followed.released = true;
        },
      }
    )
  );
  const live = livePushes();
  await on.api.pages
    .frame(app, lease)
    .watchQuery(
      await requestFor(
        { app: opened.app, revision: opened.revision },
        "notes.titles"
      ),
      (push: QuerySnapshotPush) => {
        live.push(push);
      }
    );
  return { opened, heard, followed, live, lease };
};

describe(
  "a builder's preview on their tab's one connection",
  { timeout: 180_000 },
  () => {
    it("opens, hears each write of the draft and takes it on that connection, in each tab of theirs", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { revision, write } = await chatWithDraft(builder, app, {
        "server/notes.ts": notesServer("drafted"),
      });
      const tabs = [builder, await reconnected(builder)];
      const previews = await Promise.all(
        tabs.map(async (tab) => await previewOn(tab, app))
      );

      // A write of the draft, from the chat: every tab's preview hears it on
      // its own connection, and takes it there.
      const written = await write(
        { "server/notes.ts": notesServer("again") },
        revision
      );
      await vi.waitFor(() => {
        expect(previews.map(({ heard }) => heard.at(-1))).toStrictEqual([
          written,
          written,
        ]);
      });
      const updates = await Promise.all(
        tabs.map(
          async (tab) =>
            refreshed(await tab.api.apps.preview.update(app, written, {}))
              .revision
        )
      );

      expect({
        opened: previews.map(({ opened }) => opened.revision),
        updates,
      }).toStrictEqual({
        opened: [revision, revision],
        updates: [written, written],
      });
    });

    it("hears no more of the draft, takes no update and reads no test data once its person no longer builds the App", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { revision, write } = await chatWithDraft(builder, app, {
        "server/notes.ts": notesServer("drafted"),
      });
      const colleague = await signedInApi(idp, "builder");
      await builder.api.apps.members.add(app, {
        type: "person",
        id: colleague.userId,
        role: "builder",
      });
      const theirs = await previewOn(colleague, app);
      await theirs.live.until((latest) => {
        expect(answered(latest)).toBeTruthy();
      });

      await builder.api.apps.members.remove(app, {
        type: "person",
        id: colleague.userId,
      });
      // The draft is written, and its test data changed, after.
      const written = await write(
        { "server/notes.ts": notesServer("again") },
        revision
      );
      await previewCall(
        builder,
        app,
        await requestFor({ app, revision: written }, "notes.create", {
          title: "After",
        })
      );

      // Its follow of the draft ends at the write it would have heard, and
      // its live query with core's refusal; the open and the update are
      // refused as to anyone who doesn't build the App.
      await vi.waitFor(() => {
        expect(theirs.followed.released).toBeTruthy();
      });
      await theirs.live.until((latest) => {
        expect(answered(latest)).toBeFalsy();
      });
      expect({
        heard: theirs.heard.includes(written),
        query: outcome({ result: theirs.live.pushed.at(-1)?.result }),
        update: await answer(
          colleague.api.apps.preview.update(app, written, {})
        ),
        open: await answer(colleague.api.apps.preview.open(app)),
      }).toStrictEqual({
        heard: false,
        query: "app.not_found",
        update: "app.not_found",
        open: "app.not_found",
      });
    });

    it("opens and takes each write as before for a page of the release before, whose preview has a connection of its own beside its tab's", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { revision, write } = await chatWithDraft(builder, app, {
        "server/notes.ts": notesServer("drafted"),
      });
      // The tab follows the draft on its connection; its preview opens, and
      // takes each write, on a second.
      const heard: number[] = [];
      await builder.api.drafts.watch(
        { kind: "app", id: app },
        (told: number) => {
          heard.push(told);
        }
      );
      const own = await reconnected(builder);
      const opened = await own.api.apps.preview.open(app);
      const written = await write(
        { "server/notes.ts": notesServer("again") },
        revision
      );
      await vi.waitFor(() => {
        expect(heard.at(-1)).toBe(written);
      });
      const update = refreshed(
        await own.api.apps.preview.update(app, written, {})
      );

      expect({
        opened: opened.revision,
        update: update.revision,
      }).toStrictEqual({ opened: revision, update: written });
    });
  }
);
