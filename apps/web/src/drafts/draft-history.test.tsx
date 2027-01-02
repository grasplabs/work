// @vitest-environment happy-dom
import type { AppVersion, FileDiff, ViewedApp } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft, DraftCheckpoint } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RemoveApp } from "../apps/app-remove.tsx";
import { buildsApp } from "../apps/app-role.ts";
import { DraftHistory } from "./draft-history.tsx";

// An App's History and deleting an archived App, against core's Apps,
// drafts and versions APIs as the page reaches them over RPC (the
// boundary from the web app), faked: they keep which version is live,
// the App's draft and its checkpoints, and whether the App is still
// there, and answer the page's next read with that. A workflow's
// History is the same component, on its own subject.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const appId = appIdSchema.parse("app-1");

const versionOf = (number: number): AppVersion => ({
  kind: "app",
  app: appId,
  version: number,
  label: `26.10.${number}`,
  parent: number === 1 ? null : number - 1,
  tree: `tree-${number}`,
  files: 3,
  author: "user-owner",
  createdAt: `2026-10-0${number}T09:00:00.000Z`,
});

/** A checkpoint of the draft over version 2. */
const point = (
  number: number,
  of: Partial<DraftCheckpoint>
): DraftCheckpoint => ({
  number,
  revision: number + 2,
  base: 2,
  contentHash: `hash-${number}`,
  personId: "person-ann",
  chatId: null,
  callId: null,
  turnId: null,
  restoredFrom: null,
  discarded: false,
  published: false,
  kept: false,
  setAside: [],
  createdAt: "2026-11-09T10:00:00.000Z",
  touched: [],
  changes: 1,
  ...of,
});

/**
 * The draft's checkpoints, newest first: Grasp's in Ann's chat, Ben's own
 * edit, the one publishing version 2 left (changing nothing), and one of
 * work published before.
 */
const points: DraftCheckpoint[] = [
  point(4, {
    chatId: "chat-ann",
    touched: ["src/routes/index.tsx", "server/notes.ts"],
    changes: 2,
  }),
  point(3, { personId: "person-ben", touched: ["src/routes/index.tsx"] }),
  point(2, { changes: 0, published: true }),
  point(1, { base: 1, touched: ["src/routes/old.tsx"] }),
];

const person = (userId: string, role: Identity["role"]): Identity => ({
  userId,
  email: `${userId}@acme.test`,
  name: userId,
  role,
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
});

/**
 * Core's Apps API on one App with three versions, its draft at revision 7
 * (changing `changed`), and each change asked.
 */
const fakeApps = ({
  role,
  archived = false,
  current = 2,
  changed = [],
  versions: listed = [versionOf(3), versionOf(2), versionOf(1)],
  history = points,
}: {
  role: ViewedApp["role"];
  archived?: boolean;
  current?: number;
  changed?: string[];
  /** The App's versions, newest first. */
  versions?: AppVersion[];
  /** The draft's checkpoints, newest first. */
  history?: DraftCheckpoint[];
}) => {
  const asked: unknown[][] = [];
  const app: ViewedApp = {
    id: appId,
    name: "Desk",
    description: "",
    owner: "user-owner",
    responsible: "user-owner",
    audience: null,
    blueprint: null,
    currentVersion: current,
    liveLabel: `26.10.${current}`,
    archived,
    createdAt: "2026-10-01T09:00:00.000Z",
    role,
    link: null,
  };
  let draft: Draft = {
    subject: { kind: "app", id: appId },
    base: current,
    changed,
    deleted: [],
    definitionChanged: false,
    revision: 7,
    updatedAt: "2026-11-09T10:00:00.000Z",
    updatedBy: "person-ann",
  };
  let removed = false;
  let tell: ((write: { revision: number }) => void) | undefined;
  const apps = {
    get: async (): Promise<ViewedApp> => {
      await Promise.resolve();
      return app;
    },
    delete: async (id: string): Promise<void> => {
      await Promise.resolve();
      asked.push(["remove", id]);
      removed = true;
    },
    releases: {
      // No version sealed: nothing revoked or held.
      list: async (): Promise<[]> => {
        await Promise.resolve();
        return [];
      },
    },
  };
  const versions = {
    list: async (
      _subject: { kind: string; id: string },
      _before?: number
    ): Promise<AppVersion[]> => {
      await Promise.resolve();
      return listed;
    },
    diff: async (
      { id }: { kind: string; id: string },
      from: number,
      to: number
    ): Promise<FileDiff[]> => {
      await Promise.resolve();
      asked.push(["diff", id, from, to]);
      return [{ path: "src/routes/index.tsx", change: "added", after: "" }];
    },
    restore: async (
      { id }: { kind: string; id: string },
      version: number,
      revision: number
    ) => {
      await Promise.resolve();
      asked.push(["restore version", id, version, revision]);
    },
  };
  const drafts = {
    get: async (): Promise<Draft> => {
      await Promise.resolve();
      return draft;
    },
    // Followed: told of a write by someone else (`written`).
    watch: async (
      _subject: { kind: string; id: string },
      told: (write: { revision: number }) => void
    ) => {
      await Promise.resolve();
      tell = told;
      return {
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {},
      };
    },
    // A page at a time, as core reads them: the newest fifty, or the fifty
    // before checkpoint `before`.
    checkpoints: async (
      _subject: { kind: string; id: string },
      before?: number
    ): Promise<DraftCheckpoint[]> => {
      await Promise.resolve();
      if (before !== undefined) {
        asked.push(["checkpoints before", before]);
      }
      return history
        .filter(({ number }) => before === undefined || number < before)
        .slice(0, 50);
    },
    restore: async (
      { id }: { kind: string; id: string },
      number: number,
      revision: number
    ) => {
      await Promise.resolve();
      asked.push(["restore", id, number, revision]);
      draft = { ...draft, revision: revision + 1 };
      return points[0];
    },
    discard: async ({ id }: { kind: string; id: string }, revision: number) => {
      await Promise.resolve();
      asked.push(["discard", id, revision]);
      draft = { ...draft, changed: [], revision: revision + 1 };
    },
  };
  const members = {
    list: async () =>
      await Promise.resolve([
        { userId: "person-ann", name: "Ann" },
        { userId: "person-ben", name: "Ben" },
      ]),
  };
  return {
    session: { apps, versions, drafts, members },
    asked,
    removed: () => removed,
    /** Someone else writes the draft, and its watch tells of it. */
    written: async (): Promise<void> => {
      draft = { ...draft, revision: draft.revision + 1 };
      await act(async () => {
        tell?.({ revision: draft.revision });
        await Promise.resolve();
      });
    },
  };
};

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** The App's page, its History and its Delete, for `viewer`. */
const shown = async (
  session: ReturnType<typeof fakeApps>["session"],
  viewer: Identity
) => {
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: async () => await session.apps.get(),
    component: () => {
      const app: ViewedApp = page.useLoaderData();
      return (
        <>
          <RemoveApp app={app} identity={viewer} />
          <DraftHistory
            builds={buildsApp(app) && !app.archived}
            identity={viewer}
            live={app.currentVersion}
            subject={{ kind: "app", id: app.id }}
          />
        </>
      );
    },
  });
  const apps = createRoute({
    getParentRoute: () => rootRoute,
    path: "/apps",
    component: () => <p>Apps</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, apps]),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return router;
};

const press = async (element: Element | undefined) => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** What a button says, without the words it keeps hidden for while it works or failed. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name || each.getAttribute("aria-label") === name
  );

/** The confirmation open on the page, or the page while none is. */
const dialog = (): ParentNode =>
  document.querySelector('[role="alertdialog"]') ?? document;

const menuItem = (name: string) =>
  [...document.querySelectorAll('[role="menuitem"]')].find(
    (each) => each.textContent?.trim() === name
  );

/** The section titled `title`. */
const section = (id: "draft-unpublished" | "draft-published") =>
  document.querySelector(`section[aria-labelledby="${id}"]`);

/** What each line of a section says first: its title, then what it is marked. */
const titles = (id: "draft-unpublished" | "draft-published"): string[] =>
  [...(section(id)?.querySelectorAll('[data-slot="item"]') ?? [])].map((line) =>
    [
      // A version's title, or a checkpoint's one line.
      line.querySelector('[data-slot="item-title"], [data-slot="text"]'),
      ...line.querySelectorAll('[data-slot="badge"]'),
    ]
      .map((part) => part?.textContent?.trim() ?? "")
      .join("")
  );

/** A published version's label, before what it is marked. */
const labelled = /^26\.10\.(?<number>\d+)/u;

// Numbered by the file each touched.
const pointsFrom = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) =>
    point(from - at, { touched: [`f${String(from - at)}.md`] })
  );

const versionNumbered = (number: number): AppVersion => ({
  ...versionOf(1),
  version: number,
  label: `26.10.${number}`,
  parent: number === 1 ? null : number - 1,
  tree: `tree-${number}`,
  createdAt: new Date(Date.UTC(2026, 9, 1) + number * 60_000).toISOString(),
});

describe("An App's History", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("lists the draft's checkpoints since the last publish, newest first: who, how and what each touched, on one line", async () => {
    const { session } = fakeApps({
      role: "builder",
      changed: ["src/routes/index.tsx"],
    });
    await shown(session, person("user-owner", "builder"));

    expect({
      lines: titles("draft-unpublished"),
      touched: section("draft-unpublished")?.textContent.includes(
        "src/routes/index.tsx and server/notes.ts"
      ),
    }).toStrictEqual({
      lines: [
        "Grasp, in Ann's chat · src/routes/index.tsx and server/notes.tsNow",
        "Ben edited it · src/routes/index.tsx",
      ],
      touched: true,
    });
  });

  it("shows no checkpoints while the draft has none that changed anything", async () => {
    // Its only point is the one publishing version 2 left.
    const { session } = fakeApps({
      role: "builder",
      history: points.slice(2, 3),
    });
    await shown(session, person("user-owner", "builder"));

    expect({
      unpublished: section("draft-unpublished"),
      published: titles("draft-published"),
    }).toStrictEqual({
      unpublished: null,
      published: ["26.10.3", "26.10.2Your team has this one", "26.10.1"],
    });
  });

  it("lists the checkpoints from before a discard on, each to see and restore, and never the discard's own", async () => {
    // Discarded: the draft changes nothing, its empty point a discard's.
    const discarded = point(5, { changes: 0, discarded: true });
    const { session } = fakeApps({
      role: "builder",
      history: [discarded, ...points],
    });
    await shown(session, person("user-owner", "builder"));
    const unpublished = section("draft-unpublished") ?? document;

    expect({
      lines: titles("draft-unpublished"),
      restore: [...unpublished.querySelectorAll("button")].filter(
        (each) => each.textContent.trim() === "Restore"
      ).length,
      undo: button("Discard all unpublished changes", unpublished),
    }).toStrictEqual({
      lines: [
        "Grasp, in Ann's chat · src/routes/index.tsx and server/notes.ts",
        "Ben edited it · src/routes/index.tsx",
      ],
      restore: 2,
      undo: undefined,
    });
  });

  it("lists no checkpoint that changes nothing against the one before it, a copy of it", async () => {
    // A chat that made the App kept the draft as it was: a copy.
    const { session } = fakeApps({
      role: "builder",
      changed: ["src/routes/index.tsx"],
      history: [point(5, { chatId: "chat-ann", touched: [] }), ...points],
    });
    await shown(session, person("user-owner", "builder"));

    expect(titles("draft-unpublished")).toStrictEqual([
      "Grasp, in Ann's chat · src/routes/index.tsx and server/notes.tsNow",
      "Ben edited it · src/routes/index.tsx",
    ]);
  });

  it("lists a change after a discard as the draft now, the checkpoints before the discard after it", async () => {
    const { session } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: [
        point(6, { personId: "person-ben", touched: ["notes.md"] }),
        point(5, { changes: 0, discarded: true }),
        ...points,
      ],
    });
    await shown(session, person("user-owner", "builder"));

    expect(titles("draft-unpublished")).toStrictEqual([
      "Ben edited it · notes.mdNow",
      "Grasp, in Ann's chat · src/routes/index.tsx and server/notes.ts",
      "Ben edited it · src/routes/index.tsx",
    ]);
  });

  it("keeps the checkpoints of changes undone, each to see and restore, as Undo changes promised", async () => {
    // Undone: the draft changes nothing, each point that changed some stays.
    const { session, asked } = fakeApps({ role: "builder" });
    await shown(session, person("user-owner", "builder"));
    const unpublished = section("draft-unpublished") ?? document;
    const seeIt = [...unpublished.querySelectorAll("a")].filter(
      (link) => link.textContent.trim() === "See it"
    ).length;

    await press(button("Restore", unpublished));
    await press(
      button(
        "Restore",
        document.querySelector('[role="alertdialog"]') ?? document
      )
    );

    expect({
      heading: unpublished.querySelector("h3")?.textContent,
      lines: titles("draft-unpublished"),
      seeIt,
      undo: button("Discard all unpublished changes", unpublished),
      asked,
    }).toStrictEqual({
      heading: "Checkpoints",
      // None is the draft now: each can be brought back.
      lines: [
        "Grasp, in Ann's chat · src/routes/index.tsx and server/notes.ts",
        "Ben edited it · src/routes/index.tsx",
      ],
      seeIt: 2,
      undo: undefined,
      asked: [["restore", appId, 4, 7]],
    });
  });

  it("shows the newest five checkpoints and more on Show more, reading an older page from core once those read are shown", async () => {
    const many = Array.from({ length: 60 }, (_, at) =>
      point(60 - at, { touched: ["notes.md"] })
    );
    const { session, asked } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: many,
    });
    await shown(session, person("user-owner", "builder"));
    const first = titles("draft-unpublished").length;
    await press(button("Show more"));
    const second = titles("draft-unpublished").length;
    // On to the fiftieth, all of the newest page.
    for (let pressed = 0; pressed < 8; pressed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one press at a time
      await press(button("Show more"));
    }
    const read = [...asked];
    await press(button("Show more"));
    await settled();

    expect({
      first,
      second,
      read,
      older: asked,
      shown: titles("draft-unpublished").length,
      more: button("Show more") !== undefined,
    }).toStrictEqual({
      first: 5,
      second: 10,
      read: [],
      older: [["checkpoints before", 11]],
      shown: 55,
      more: true,
    });
  });

  it("reads on from the newest page once more were written than a page holds, never skipping the checkpoints between", async () => {
    const many = pointsFrom(100, 100);
    const { session } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: many,
    });
    await shown(session, person("user-owner", "builder"));
    // On to the fifty-fifth: both pages of the hundred read.
    for (let pressed = 0; pressed < 10; pressed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one press at a time
      await press(button("Show more"));
    }
    await settled();
    // Sixty written since, and the draft read again at its new revision.
    many.unshift(...pointsFrom(160, 60));
    const unpublished = section("draft-unpublished") ?? document;
    await press(button("Restore", unpublished));
    await press(
      button(
        "Restore",
        document.querySelector('[role="alertdialog"]') ?? document
      )
    );
    await settled();
    await press(button("Show more"));
    await settled();
    const files = titles("draft-unpublished").map((title) =>
      Number(/f(?<number>\d+)\.md/u.exec(title)?.groups?.number)
    );

    expect(files).toStrictEqual(
      Array.from({ length: 60 }, (_, at) => 160 - at)
    );
  });

  it("keeps the checkpoints read when an older page can't be read, says so, and reads it on the next Show more", async () => {
    const many = Array.from({ length: 60 }, (_, at) =>
      point(60 - at, { touched: ["notes.md"] })
    );
    const { session } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: many,
    });
    const read = session.drafts.checkpoints;
    let refused = 1;
    session.drafts.checkpoints = async (subject, before) => {
      if (before !== undefined && refused > 0) {
        refused -= 1;
        throw new Error("Core is unreachable");
      }
      return await read(subject, before);
    };
    await shown(session, person("user-owner", "builder"));
    for (let pressed = 0; pressed < 10; pressed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one press at a time
      await press(button("Show more"));
    }
    await settled();
    const failed = {
      shown: titles("draft-unpublished").length,
      said: section("draft-unpublished")?.textContent.includes(
        "couldn't be read"
      ),
      more: button("Show more") !== undefined,
    };
    await press(button("Show more"));
    await settled();

    expect({ failed, shown: titles("draft-unpublished").length }).toStrictEqual(
      {
        failed: { shown: 50, said: true, more: true },
        shown: 60,
      }
    );
  });

  it("keeps the checkpoints read when the newest page can't be read again, and reads it on Try again", async () => {
    const many = Array.from({ length: 12 }, (_, at) =>
      point(12 - at, { touched: ["notes.md"] })
    );
    const { session } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: many,
    });
    const read = session.drafts.checkpoints;
    let refusing = false;
    session.drafts.checkpoints = async (subject, before) => {
      if (refusing) {
        refusing = false;
        throw new Error("Core is unreachable");
      }
      return await read(subject, before);
    };
    await shown(session, person("user-owner", "builder"));
    await press(button("Show more"));
    // Read again at the draft's next revision, which fails once.
    refusing = true;
    const unpublished = section("draft-unpublished") ?? document;
    await press(button("Restore", unpublished));
    await press(
      button(
        "Restore",
        document.querySelector('[role="alertdialog"]') ?? document
      )
    );
    await settled();
    const failed = {
      shown: titles("draft-unpublished").length,
      again: button("Try again") !== undefined,
    };
    await press(button("Try again"));
    await settled();

    expect({
      failed,
      shown: titles("draft-unpublished").length,
      again: button("Try again") !== undefined,
    }).toStrictEqual({
      failed: { shown: 10, again: true },
      shown: 10,
      again: false,
    });
  });

  it("offers Show more past exactly a page of checkpoints until core has no older one", async () => {
    const many = Array.from({ length: 50 }, (_, at) =>
      point(50 - at, { touched: ["notes.md"] })
    );
    const { session, asked } = fakeApps({
      role: "builder",
      changed: ["notes.md"],
      history: many,
    });
    await shown(session, person("user-owner", "builder"));
    for (let pressed = 0; pressed < 9; pressed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one press at a time
      await press(button("Show more"));
    }
    await settled();
    const all = {
      shown: titles("draft-unpublished").length,
      more: button("Show more") !== undefined,
    };
    await press(button("Show more"));
    await settled();

    expect({
      all,
      asked,
      shown: titles("draft-unpublished").length,
      more: button("Show more") !== undefined,
    }).toStrictEqual({
      all: { shown: 50, more: true },
      asked: [["checkpoints before", 1]],
      shown: 50,
      more: false,
    });
  });

  it("restores an earlier state over the revision seen, and discards the draft, each only once the person confirms", async () => {
    const { session, asked } = fakeApps({
      role: "builder",
      changed: ["src/routes/index.tsx"],
    });
    await shown(session, person("user-owner", "builder"));
    const unpublished = section("draft-unpublished") ?? document;

    await press(button("Restore", unpublished));
    await press(button("Cancel"));
    const afterCancel = [...asked];
    await press(button("Restore", unpublished));
    await press(
      button(
        "Restore",
        document.querySelector('[role="alertdialog"]') ?? document
      )
    );
    await press(button("Discard all unpublished changes"));
    await press(
      button(
        "Discard changes",
        document.querySelector('[role="alertdialog"]') ?? document
      )
    );

    expect({ afterCancel, asked }).toStrictEqual({
      afterCancel: [],
      asked: [
        ["restore", appId, 3, 7],
        ["discard", appId, 8],
      ],
    });
  });

  it("answers for the draft as it was when asked, never for one written while the question was open", async () => {
    const { session, asked, written } = fakeApps({
      role: "builder",
      changed: ["src/routes/index.tsx"],
    });
    await shown(session, person("user-owner", "builder"));

    await press(button("Discard all unpublished changes"));
    await written();
    await press(button("Discard changes", dialog()));

    expect(asked).toStrictEqual([["discard", appId, 7]]);
  });

  it("says why an earlier version wasn't restored, without waiting for the page it reads again", async () => {
    const { session, asked } = fakeApps({ role: "builder" });
    session.versions.restore = async () => {
      session.apps.get = async () => {
        asked.push(["read again"]);
        const { promise } = Promise.withResolvers<never>();
        return await promise;
      };
      await Promise.reject(draftErrors.create("draft.conflict"));
    };
    await shown(session, person("user-owner", "builder"));

    await press(button("Actions for 26.10.1"));
    await press(menuItem("Restore"));
    await press(button("Restore", dialog()));

    expect({
      asked,
      said: section("draft-published")?.textContent.includes(
        "Someone changed it meanwhile."
      ),
    }).toStrictEqual({ asked: [["read again"]], said: true });
  });

  it("opens an earlier state, and a published version, in the workspace's preview, read-only", async () => {
    const { session } = fakeApps({
      role: "builder",
      changed: ["src/routes/index.tsx"],
    });
    await shown(session, person("user-owner", "builder"));
    const preview = [
      ...(section("draft-unpublished")?.querySelectorAll("a") ?? []),
    ].find((link) => link.textContent.trim() === "See it");
    await press(button("Actions for 26.10.1"));
    const version = menuItem("See this version");

    expect({
      point: preview?.getAttribute("href"),
      version: version?.getAttribute("href"),
    }).toStrictEqual({
      point: "/apps/app-1?point=3",
      version: "/apps/app-1?version=1",
    });
  });

  it("shows what a version changed against the one it was made from", async () => {
    const { session, asked } = fakeApps({ role: "builder" });
    await shown(session, person("user-owner", "builder"));

    await press(button("Actions for 26.10.3"));
    await press(menuItem("View changes"));

    expect({
      asked,
      shown: document
        .querySelector('[data-slot="sheet-body"]')
        ?.textContent.includes("src/routes/index.tsx"),
    }).toStrictEqual({ asked: [["diff", appId, 2, 3]], shown: true });
  });

  it("lets a builder restore an earlier version as the draft, over the draft as read, only once they confirm, the live one staying", async () => {
    const { session, asked } = fakeApps({ role: "builder" });
    await shown(session, person("user-owner", "builder"));

    await press(button("Actions for 26.10.1"));
    await press(menuItem("Restore"));
    await press(button("Cancel"));
    const afterCancel = [...asked];
    await press(button("Actions for 26.10.1"));
    await press(menuItem("Restore"));
    await press(button("Restore", dialog()));

    expect({
      afterCancel,
      asked,
      listed: titles("draft-published"),
    }).toStrictEqual({
      afterCancel: [],
      asked: [["restore version", appId, 1, 7]],
      listed: ["26.10.3", "26.10.2Your team has this one", "26.10.1"],
    });
  });

  it("says a version never live was created, not published, and names it without a label", async () => {
    const { session } = fakeApps({
      role: "builder",
      versions: [versionOf(2), { ...versionOf(1), label: null }],
    });
    await shown(session, person("user-owner", "builder"));
    const listed = titles("draft-published");
    const created = document.body.textContent.includes("You created it");

    await press(button("Actions for the version not shared yet"));
    const offered = [...document.querySelectorAll('[role="menuitem"]')].map(
      (each) => each.textContent.trim()
    );

    expect({ listed, created, offered }).toStrictEqual({
      listed: ["26.10.2Your team has this one", "Not shared yet"],
      created: true,
      offered: ["See this version", "Restore"],
    });
  });

  it("drops an older page still on its way when the versions move, and goes on from the newest", async () => {
    const total = 250;
    // The newest fifty never live yet: one published elsewhere moves them.
    const { session } = fakeApps({ role: "builder", current: total - 50 });
    // The third page waits until the test lets it answer.
    const third = Promise.withResolvers<boolean>();
    session.versions.list = async (
      _subject: { kind: string; id: string },
      before?: number
    ): Promise<AppVersion[]> => {
      if (before === 51) {
        await third.promise;
      }
      const top = before === undefined ? total : before - 1;
      return Array.from({ length: Math.min(100, top) }, (_, at) =>
        versionNumbered(top - at)
      );
    };
    const router = await shown(session, person("user-owner", "builder"));
    await press(button("Show older versions"));
    await press(button("Show older versions"));

    // The versions move while the third page is read: the newest page is
    // read again, and the third, answering after, continues nothing.
    const read = session.apps.get;
    session.apps.get = async (): Promise<ViewedApp> => ({
      ...(await read()),
      currentVersion: 210,
      liveLabel: "26.10.210",
    });
    await act(async () => {
      await router.invalidate();
    });
    await act(async () => {
      third.resolve(true);
      await Promise.resolve();
    });
    await settled();
    const numbers = titles("draft-published").map((title) =>
      Number(labelled.exec(title)?.groups?.number)
    );

    expect({
      count: numbers.length,
      first: numbers[0],
      last: numbers.at(-1),
      older: button("Show older versions") !== undefined,
    }).toStrictEqual({ count: 100, first: 250, last: 151, older: true });
  });
});

/** A workflow's version, labelled as an App's is. */
const workflowVersionOf = (number: number): WorkflowResourceVersion => ({
  kind: "workflow",
  resourceId: "workflow-1",
  version: number,
  contractVersion: `1.${number}.0`,
  label: `26.10.${number}`,
  definitionHash: "definition",
  contractHash: "contract",
  manifestHash: "manifest",
  bindings: [],
  modelSteeredWrites: [],
  build: { hash: "build" },
  author: "user-owner",
  createdAt: `2026-10-0${number}T09:00:00.000Z`,
});

describe("A workflow's History", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("is an App's, on its own subject: its versions by their labels, published and the one that runs live, no preview, an earlier version restored as the draft through the same versions", async () => {
    const { session: apps, asked } = fakeApps({ role: "builder" });
    const session = {
      ...apps,
      versions: {
        ...apps.versions,
        list: async (): Promise<WorkflowResourceVersion[]> => {
          await Promise.resolve();
          return [workflowVersionOf(2), workflowVersionOf(1)];
        },
      },
    };
    const core = {
      withSession: async <T,>(
        run: (reached: typeof session) => Promise<T>
      ): Promise<T> => await run(session),
    };
    const rootRoute = createRootRoute({
      component: () => (
        <DraftHistory
          builds
          identity={person("user-owner", "builder")}
          live={2}
          subject={{ kind: "workflow", id: "workflow-1" }}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory(),
      context: { core },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
      await router.load();
    });
    await settled();
    const listed = titles("draft-published");
    const published = document.body.textContent.includes("You published it");
    const seeIt = [
      ...(section("draft-unpublished")?.querySelectorAll("a") ?? []),
    ].length;
    const named = ["26.10.2", "26.10.1"].map(
      (label) => button(`Actions for ${label}`) !== undefined
    );

    await press(button("Actions for 26.10.1"));
    const offered = [...document.querySelectorAll('[role="menuitem"]')].map(
      (each) => each.textContent.trim()
    );
    await press(menuItem("Restore"));
    await press(button("Restore", dialog()));

    expect({ listed, published, seeIt, named, offered, asked }).toStrictEqual({
      listed: ["26.10.2Live", "26.10.1"],
      published: true,
      seeIt: 0,
      named: [true, true],
      offered: ["Restore"],
      asked: [["restore version", "workflow-1", 1, 7]],
    });
  });
});

const shownFor = async (
  viewer: Identity,
  archived: boolean
): Promise<boolean> => {
  const { session } = fakeApps({ role: "builder", archived });
  await shown(session, viewer);
  const offered = button("Delete") !== undefined;
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  return offered;
};

describe("Deleting an archived App", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("lets its owner delete it once archived, after asking, and leaves for Apps", async () => {
    const { session, asked } = fakeApps({
      role: "builder",
      archived: true,
    });
    const router = await shown(session, person("user-owner", "builder"));

    await press(button("Delete"));
    await press(button("Delete for good"));

    expect({ asked, at: router.state.location.pathname }).toStrictEqual({
      asked: [["remove", appId]],
      at: "/apps",
    });
  });

  it("offers it to nobody else, and not before it is archived", async () => {
    expect({
      admin: await shownFor(person("user-admin", "admin"), true),
      otherBuilder: await shownFor(person("user-bo", "builder"), true),
      unarchived: await shownFor(person("user-owner", "builder"), false),
    }).toStrictEqual({
      admin: true,
      otherBuilder: false,
      unarchived: false,
    });
  });
});
