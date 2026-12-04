import type { PreviewRefresh } from "@grasp-os/shared/chat";
import type { DraftTold } from "@grasp-os/shared/drafts";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { describe, expect, it, vi } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { livePushes, notesApp, notesFiles } from "./preview-drafts.ts";
import {
  chatWithDraft,
  outcome,
  previewCall,
  requestFor,
  revisionsInto,
} from "./previews.ts";
import { openRpc, signedInApi } from "./sign-in.ts";

// A builder's preview of an App's draft on their tab's one connection to
// core, as the page has it: the open, the frame's own way to its App, the
// draft's follow and each build of it pushed there, all on the connection
// the tab signed in on once. Threat model, each tried below:
//
// - Someone who stops building the App while their preview is open keeps
//   hearing the draft's writes, being pushed its builds, or reading its
//   test data: each is checked again for who builds the App now, as a
//   connection of the preview's own checked it.
// - One tab's preview missing a write another tab of theirs made, or its
//   build.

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
 * titles. What it heard of the draft's writes and of their builds, and of
 * the query.
 */
const previewOn = async (on: Person, app: string) => {
  const opened = await on.api.apps.preview.open(app);
  const { lease } = opened;
  if (lease === undefined) {
    throw new Error("The preview opened with no lease.");
  }
  const heard: number[] = [];
  const built: PreviewRefresh[] = [];
  const hear = revisionsInto(heard);
  const followed = { released: false };
  await on.api.drafts.watch(
    { kind: "app", id: app },
    Object.assign(
      (told: DraftTold) => {
        hear(told);
        if (told.preview !== undefined && "refresh" in told.preview) {
          built.push(told.preview.refresh);
        }
      },
      {
        [Symbol.dispose]: () => {
          followed.released = true;
        },
      }
    ),
    { builds: true }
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
  return { opened, heard, built, followed, live, lease };
};

describe(
  "a builder's preview on their tab's one connection",
  { timeout: 180_000 },
  () => {
    it("opens, hears each write of the draft and is pushed its build on that connection, in each tab of theirs, asking for nothing", async () => {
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
      // its own connection, and is pushed its build there.
      const written = await write(
        { "server/notes.ts": notesServer("again") },
        revision
      );
      await vi.waitFor(() => {
        expect(
          previews.map(({ heard, built }) => [
            heard.at(-1),
            built.at(-1)?.revision,
          ])
        ).toStrictEqual([
          [written, written],
          [written, written],
        ]);
      });

      expect(previews.map(({ opened }) => opened.revision)).toStrictEqual([
        revision,
        revision,
      ]);
    });

    it("tells a page that hosts no preview frame the draft's revisions, never its builds", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { revision, write } = await chatWithDraft(builder, app, {
        "server/notes.ts": notesServer("drafted"),
      });
      // The page that hosts the frame, and one beside it that shows the
      // draft's code alone.
      const preview = await previewOn(builder, app);
      const code: DraftTold[] = [];
      await builder.api.drafts.watch(
        { kind: "app", id: app },
        (told: DraftTold) => {
          code.push(told);
        }
      );

      const written = await write(
        { "server/notes.ts": notesServer("again") },
        revision
      );
      // Told as the frame's page was: the write's telling, and its build's.
      await vi.waitFor(() => {
        expect({
          built: preview.built.at(-1)?.revision,
          heard: code.filter(({ revision: at }) => at === written).length,
        }).toStrictEqual({ built: written, heard: 2 });
      });

      expect(
        code.filter(({ preview: built }) => built !== undefined)
      ).toStrictEqual([]);
    });

    it("hears no more of the draft, is pushed no build and reads no test data once its person no longer builds the App", async () => {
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
      // its live query with core's refusal, no build of it pushed; the
      // open is refused as to anyone who doesn't build the App.
      await vi.waitFor(() => {
        expect(theirs.followed.released).toBeTruthy();
      });
      await theirs.live.until((latest) => {
        expect(answered(latest)).toBeFalsy();
      });
      expect({
        heard: theirs.heard.includes(written),
        built: theirs.built.some(({ revision: at }) => at >= written),
        query: outcome({ result: theirs.live.pushed.at(-1)?.result }),
        open: await answer(colleague.api.apps.preview.open(app)),
      }).toStrictEqual({
        heard: false,
        built: false,
        query: "app.not_found",
        open: "app.not_found",
      });
    });
  }
);
