import { appErrors } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { PreviewBundle } from "@grasp-os/shared/previews";
import { describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { coreStandIn } from "../testing/test-core.ts";
import { openPreviewEarly, takeEarlyOpen } from "./preview-opens.ts";

// An App's preview opened as its route is entered, for its frame to take
// (preview-opens.ts), over the tab's real connection to a stand-in core
// signed in as Ada. How it could go wrong, each tried below: a frame
// taking another preview's open (another App, or a checkpoint of it); two
// frames taking one open; a frame starting long after on an answer from
// then; a frame taking a refusal in place of asking itself; a second
// connection for it.

const notes = appIdSchema.parse("notes");

/** What core answers for `app` at `point`, if a checkpoint. */
const bundleOf = (app: string, point?: number): PreviewBundle => ({
  app: appIdSchema.parse(app),
  name: "Notes",
  artifact: `artifact-${point ?? "now"}`,
  frame: { address: "https://app.example", code: "code", key: "key" },
  revision: point ?? 3,
  pages: ["/"],
});

/** The tab's connection to core as Ada, whose opens `open` answers, counted. */
const tabWhoseOpens = (
  open: (app: string, point?: number) => Promise<PreviewBundle>
) => {
  const asked: string[] = [];
  let connections = 0;
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () => {
      connections += 1;
      const session = {
        whoami: async () => await Promise.resolve({ userId: "ada" }),
        apps: {
          preview: {
            open: async (app: string, point?: number) => {
              asked.push(point === undefined ? app : `${app}@${point}`);
              return await open(app, point);
            },
          },
        },
      };
      return coreStandIn({
        authenticate: async () => await Promise.resolve(session),
      }).api;
    },
    watchPage: () => {
      // The page never comes back here.
    },
  });
  return { core, asked, connections: () => connections };
};

describe("a preview opened as its route is entered", () => {
  it("is taken once, by the frame of that preview alone, on the tab's one connection", async () => {
    const tab = tabWhoseOpens(
      async (app, point) => await Promise.resolve(bundleOf(app, point))
    );
    openPreviewEarly(tab.core, { app: notes }, { now: 0 });
    const otherApp = await takeEarlyOpen(tab.core, { app: "invoices" }, 10);
    const checkpoint = await takeEarlyOpen(
      tab.core,
      { app: notes, point: 2 },
      10
    );
    const first = await takeEarlyOpen(tab.core, { app: notes }, 10);
    const second = await takeEarlyOpen(tab.core, { app: notes }, 10);

    expect({
      otherApp,
      checkpoint,
      first: first?.artifact,
      second,
      asked: tab.asked,
      connections: tab.connections(),
    }).toStrictEqual({
      otherApp: undefined,
      checkpoint: undefined,
      first: "artifact-now",
      second: undefined,
      asked: ["notes"],
      connections: 1,
    });
  });

  it("opens nothing again while the workspace stays on it, and opens another App or checkpoint it moves to", async () => {
    const tab = tabWhoseOpens(
      async (app, point) => await Promise.resolve(bundleOf(app, point))
    );
    openPreviewEarly(tab.core, { app: notes }, { now: 0 });
    await takeEarlyOpen(tab.core, { app: notes }, 10);
    // Another of its views, then a checkpoint of it, then another App.
    openPreviewEarly(tab.core, { app: notes }, { unlessLast: true, now: 20 });
    openPreviewEarly(
      tab.core,
      { app: notes, point: 2 },
      { unlessLast: true, now: 30 }
    );
    const checkpoint = await takeEarlyOpen(
      tab.core,
      { app: notes, point: 2 },
      40
    );
    openPreviewEarly(
      tab.core,
      { app: "invoices" },
      { unlessLast: true, now: 50 }
    );
    await takeEarlyOpen(tab.core, { app: "invoices" }, 60);
    // Back to it later: a visit opens it again.
    openPreviewEarly(tab.core, { app: notes }, { now: 70 });
    await takeEarlyOpen(tab.core, { app: notes }, 80);

    expect({
      checkpoint: checkpoint?.artifact,
      asked: tab.asked,
    }).toStrictEqual({
      checkpoint: "artifact-2",
      asked: ["notes", "notes@2", "invoices", "notes"],
    });
  });

  it("is left to a frame that starts half a minute after, which opens afresh", async () => {
    const tab = tabWhoseOpens(
      async (app) => await Promise.resolve(bundleOf(app))
    );
    openPreviewEarly(tab.core, { app: notes }, { now: 0 });
    await expect(
      takeEarlyOpen(tab.core, { app: notes }, 30_000)
    ).resolves.toBeUndefined();
  });

  it("hands the frame no refusal: it asks core itself, and hears core's own answer", async () => {
    const tab = tabWhoseOpens(async () => {
      await Promise.resolve();
      throw appErrors.create("app.not_found");
    });
    openPreviewEarly(tab.core, { app: notes }, { now: 0 });
    await expect(
      takeEarlyOpen(tab.core, { app: notes }, 10)
    ).resolves.toBeUndefined();
  });
});
