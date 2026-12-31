// @vitest-environment happy-dom
import type { ChatWork } from "@grasp-os/shared/chat";
import type {
  Draft,
  DraftRead,
  DraftTold,
  DraftWatchOptions,
} from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Subject } from "@grasp-os/shared/subject";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { noChatWork, useDraft } from "./use-draft.ts";

// An App's draft as a page follows it (`useDraft`), against core's drafts
// API as the page reaches it over RPC, faked: core keeps the draft, tells
// the page's watch the revision of each write and the build of its
// preview, and answers each read with the draft as it is then, or holds a
// read until the test lets it go.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const subject: Subject = { kind: "app", id: appIdSchema.parse("app-1") };

const draftAt = (revision: number): Draft => ({
  subject,
  base: 1,
  changed: ["src/routes/index.tsx"],
  deleted: [],
  definitionChanged: false,
  revision,
  updatedAt: "2026-11-20T08:00:00.000Z",
  updatedBy: "user-1",
});

/**
 * Core's drafts, at `revision`: `asked` lists the revision each read
 * found, `hold` keeps the answers to the next ones until `letGo`, `refuse`
 * makes the next ones fail until `answer`, and `write` makes a new
 * revision and tells the watch, as core's apps/drafts/followers.ts does.
 */
const fakeDrafts = (revision: number) => {
  let now = revision;
  let held: PromiseWithResolvers<boolean> | undefined;
  let refusing = false;
  let tell: ((told: DraftTold) => void) | undefined;
  // Whether the watch asked for the builds of the preview.
  let builds = false;
  const asked: number[] = [];
  const session = {
    drafts: {
      get: async (): Promise<Draft> => {
        const found = now;
        asked.push(found);
        await held?.promise;
        if (refusing) {
          throw new Error("Refused.");
        }
        return draftAt(found);
      },
      watch: async (
        _subject: Subject,
        onTold: (told: DraftTold) => void,
        options: DraftWatchOptions = {}
      ) => {
        tell = onTold;
        builds = options.builds === true;
        await Promise.resolve();
        return {
          release: async () => {
            await Promise.resolve();
          },
          [Symbol.dispose]: () => {},
        };
      },
    },
  };
  return {
    core: {
      withSession: async <T,>(
        run: (reached: typeof session) => Promise<T>
      ): Promise<T> => await run(session),
    },
    asked,
    hold: () => {
      held = Promise.withResolvers<boolean>();
    },
    letGo: () => {
      held?.resolve(true);
      held = undefined;
    },
    refuse: () => {
      refusing = true;
    },
    answer: () => {
      refusing = false;
    },
    /** Tells the watch of revision `revision` as it stands, written or not. */
    tell: (told: number) => {
      tell?.({ revision: told });
    },
    write: () => {
      now += 1;
      tell?.({ revision: now });
    },
    /** A write the watch isn't told of, or not yet. */
    writeUntold: () => {
      now += 1;
    },
    /**
     * Tells the watch the build of the preview at the revision now, its
     * entry `entry`, as core does a watch that asked for builds; one that
     * didn't, the revision alone.
     */
    built: (entry: string, at = now) => {
      if (!builds) {
        tell?.({ revision: at });
        return;
      }
      tell?.({
        revision: at,
        preview: {
          refresh: {
            revision: at,
            entry,
            modules: { [entry]: 10 },
            css: "",
            kit: [],
            kitOpened: 0,
            packages: {},
            pages: ["/"],
          },
        },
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

/** A number the page wrote into an attribute; none where it wrote none. */
const number = (value: string | undefined): number | undefined =>
  value === undefined ? undefined : Number(value);

/** The revision the page's own save makes, the next after the one it opens at. */
const savedAt = 4;

/**
 * What the page knows of the draft, as `useDraft` says it: the revision it
 * hands on, the revision of the draft it read, and a way to say the chat's
 * agent wrote.
 */
const followed = async (
  fake: ReturnType<typeof fakeDrafts>,
  options: { builds?: boolean; seed?: DraftRead } = {}
) => {
  const Page = () => {
    const [worked, setWorked] = useState<readonly ChatWork[]>(noChatWork);
    const { draft, revision, told, wrote } = useDraft(subject, worked, options);
    const preview = told?.built?.preview;
    const entry =
      preview !== undefined && "refresh" in preview
        ? preview.refresh.entry
        : undefined;
    return (
      <>
        <output
          data-built={entry}
          data-read={draft?.revision}
          data-revision={revision}
        />
        <button
          onClick={() => {
            // Another list: the chat's agent wrote again.
            setWorked((before) => [
              {
                kind: "app",
                id: "app-written",
                updatedAt: new Date(before.length + 1).toISOString(),
                callId: null,
              },
              ...before,
            ]);
          }}
          type="button"
        >
          Worked
        </button>
        <button
          data-save=""
          onClick={() => {
            wrote(savedAt);
          }}
          type="button"
        >
          Save
        </button>
      </>
    );
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory(),
    context: { core: fake.core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await settled();
  return {
    seen: () => {
      const said = document.querySelector("output");
      return {
        revision: number(said?.dataset.revision),
        read: number(said?.dataset.read),
      };
    },
    built: () => document.querySelector("output")?.dataset.built,
    /** The page's own save, which core answered with `savedAt`. */
    save: async () => {
      await act(async () => {
        document.querySelector<HTMLElement>("[data-save]")?.click();
        await Promise.resolve();
      });
      await settled();
    },
    worked: async () => {
      await act(async () => {
        document.querySelector("button")?.click();
        await Promise.resolve();
      });
      await settled();
    },
  };
};

/** Whose draft the page shows, and its revision. */
const whichShown = () => {
  const said = document.querySelector("output")?.dataset;
  return { of: said?.of, read: number(said?.read) };
};

/** Presses the page's one button, then what it shows once settled. */
const openNext = async () => {
  await act(async () => {
    document.querySelector("button")?.click();
    await Promise.resolve();
  });
  await settled();
  return whichShown();
};

/** Takes the page down, for another to be opened after it. */
const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
};

describe(useDraft, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("hands a write's revision on as the watch tells it, before the draft is read again", async () => {
    const fake = fakeDrafts(3);
    const { seen } = await followed(fake);
    const before = seen();

    fake.hold();
    await act(async () => {
      fake.write();
      await Promise.resolve();
    });
    await settled();
    const whileRead = seen();
    fake.letGo();
    await settled();

    expect({
      before,
      whileRead,
      after: seen(),
      asked: fake.asked,
    }).toStrictEqual({
      before: { revision: 3, read: 3 },
      // The new revision at once; the draft as read before until its read lands.
      whileRead: { revision: 4, read: 3 },
      after: { revision: 4, read: 4 },
      asked: [3, 4],
    });
  });

  it("reads once for the page's own save, whether the watch tells of it before, after or never", async () => {
    const asked: Record<string, number[]> = {};
    for (const order of ["before", "after", "never"]) {
      const fake = fakeDrafts(savedAt - 1);
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      const page = await followed(fake);
      if (order === "before") {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await act(async () => {
          fake.write();
          await Promise.resolve();
        });
      } else {
        fake.writeUntold();
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await page.save();
      if (order === "after") {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await act(async () => {
          fake.tell(savedAt);
          await Promise.resolve();
        });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await settled();
      }
      expect(page.seen()).toStrictEqual({ revision: savedAt, read: savedAt });
      asked[order] = fake.asked;
      leave();
    }

    expect(asked).toStrictEqual({
      before: [3, 4],
      after: [3, 4],
      never: [3, 4],
    });
  });

  it("reads nothing more for a revision it read already, as the watch tells it once followed", async () => {
    const fake = fakeDrafts(3);
    const { seen } = await followed(fake);

    await act(async () => {
      fake.tell(3);
      await Promise.resolve();
    });
    await settled();

    expect({ seen: seen(), asked: fake.asked }).toStrictEqual({
      seen: { revision: 3, read: 3 },
      asked: [3],
    });
  });

  it("hands each build of the preview on as the watch pushes it to a page that hosts its frame, reading nothing more for it, and none to a page that hosts none", async () => {
    const hosting = fakeDrafts(3);
    const frame = await followed(hosting, { builds: true });
    const before = frame.built();
    await act(async () => {
      hosting.write();
      hosting.built("desk-4");
      await Promise.resolve();
    });
    await settled();
    const took = {
      before,
      built: frame.built(),
      seen: frame.seen(),
      asked: hosting.asked,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const other = fakeDrafts(3);
    const code = await followed(other);
    await act(async () => {
      other.write();
      other.built("desk-4");
      await Promise.resolve();
    });
    await settled();

    expect({
      took,
      none: { built: code.built(), seen: code.seen() },
    }).toStrictEqual({
      took: {
        before: undefined,
        built: "desk-4",
        seen: { revision: 4, read: 4 },
        asked: [3, 4],
      },
      none: { built: undefined, seen: { revision: 4, read: 4 } },
    });
  });

  it("reads nothing more for the draft the page loaded with, until the watch tells of a write since", async () => {
    const fake = fakeDrafts(3);
    const page = await followed(fake, {
      seed: { ...draftAt(3), liveOutdated: false },
    });
    const loaded = page.seen();
    await act(async () => {
      // The watch tells the revision the page loaded with.
      fake.tell(3);
      await Promise.resolve();
    });
    await settled();
    const told = [...fake.asked];
    await act(async () => {
      fake.write();
      await Promise.resolve();
    });
    await settled();

    expect({ loaded, told, written: fake.asked }).toStrictEqual({
      loaded: { revision: 3, read: 3 },
      told: [],
      written: [4],
    });
  });

  it("shows what the page loaded each time it opens a draft again, not what it loaded the first time", async () => {
    const fake = fakeDrafts(5);
    const other: Subject = { kind: "app", id: appIdSchema.parse("app-2") };
    // What the page's loader read each time it opened one, in order.
    const loads: DraftRead[] = [
      { ...draftAt(3), liveOutdated: false },
      { ...draftAt(5), subject: other, liveOutdated: false },
      { ...draftAt(5), liveOutdated: false },
    ];
    const Page = () => {
      const [opened, setOpened] = useState(0);
      const seed = loads[opened];
      const { draft } = useDraft(seed?.subject, noChatWork, { seed });
      return (
        <>
          <output data-of={draft?.subject.id} data-read={draft?.revision} />
          <button
            onClick={() => {
              setOpened((before) => before + 1);
            }}
            type="button"
          >
            Open the next
          </button>
        </>
      );
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory(),
      context: { core: fake.core },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    await settled();
    const shown = [whichShown(), await openNext(), await openNext()];

    expect({ shown, asked: fake.asked }).toStrictEqual({
      shown: [
        { of: "app-1", read: 3 },
        { of: "app-2", read: 5 },
        { of: "app-1", read: 5 },
      ],
      asked: [],
    });
  });

  it("hands on the newest build of the preview pushed though the page knows a newer revision already", async () => {
    const fake = fakeDrafts(3);
    const { seen, built } = await followed(fake, { builds: true });
    await act(async () => {
      fake.write();
      fake.write();
      await Promise.resolve();
    });
    await settled();
    // Revision 4's build, told once the page knows of 5.
    await act(async () => {
      fake.built("desk-4", 4);
      await Promise.resolve();
    });
    await settled();

    expect({ seen: seen(), built: built() }).toStrictEqual({
      seen: { revision: 5, read: 5 },
      built: "desk-4",
    });
  });

  it("follows the writes told while a read is on its way with one read of the newest", async () => {
    const fake = fakeDrafts(3);
    const { seen } = await followed(fake);

    fake.hold();
    await act(async () => {
      fake.write();
      fake.write();
      fake.write();
      await Promise.resolve();
    });
    fake.letGo();
    await settled();

    expect({ seen: seen(), asked: fake.asked }).toStrictEqual({
      seen: { revision: 6, read: 6 },
      asked: [3, 4, 6],
    });
  });

  it("waits for the next write after a read that failed, however far the watch told it is behind", async () => {
    const fake = fakeDrafts(3);
    const { seen } = await followed(fake);

    fake.refuse();
    await act(async () => {
      fake.write();
      await Promise.resolve();
    });
    await settled();
    const refused = { seen: seen(), asked: [...fake.asked] };
    fake.answer();
    await act(async () => {
      fake.write();
      await Promise.resolve();
    });
    await settled();

    expect({ refused, seen: seen(), asked: fake.asked }).toStrictEqual({
      // The draft as read before, the told revision handed on all the same.
      refused: { seen: { revision: 4, read: 3 }, asked: [3, 4] },
      seen: { revision: 5, read: 5 },
      asked: [3, 4, 5],
    });
  });

  it("reads once for a telling past what a fresh read finds, drops it, and takes the next write", async () => {
    // A telling of another store's revision (one kept before the draft
    // moved into its object): far past the draft's own.
    const fake = fakeDrafts(3);
    const { seen } = await followed(fake);

    await act(async () => {
      fake.tell(57);
      await Promise.resolve();
    });
    await settled();
    await settled();
    const stale = { seen: seen(), asked: [...fake.asked] };
    await act(async () => {
      fake.write();
      await Promise.resolve();
    });
    await settled();

    expect({ stale, seen: seen(), asked: fake.asked }).toStrictEqual({
      // One read for it, and the draft as read: nothing newer is coming.
      stale: { seen: { revision: 3, read: 3 }, asked: [3, 3] },
      seen: { revision: 4, read: 4 },
      asked: [3, 3, 4],
    });
  });

  it("reads again when the chat says its agent wrote, whatever the watch told", async () => {
    const fake = fakeDrafts(3);
    const { seen, worked } = await followed(fake);

    await worked();

    expect({ seen: seen(), asked: fake.asked }).toStrictEqual({
      seen: { revision: 3, read: 3 },
      asked: [3, 3],
    });
  });
});
