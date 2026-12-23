// @vitest-environment happy-dom
import type { DraftCheck, DraftRead } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import type { PublishedWorkflow } from "../workflows/publish-facts.tsx";
import { useLeaveUnsaved } from "../workflows/use-leave-unsaved.ts";
import type { Worked } from "./publish-review.ts";
import { ShareWithTeam } from "./share-with-team.tsx";
import { useMembersRead } from "./sharing.tsx";

// Publish's popover on a workflow's page, against core's drafts as the page
// reaches them over RPC, faked: where it stands names the version live by
// its label (`YY.MM.N`), as an App's does.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** Who is signed in: the workflow's builder. */
const ada: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** A workflow's draft over version 3, its definition changed. */
const draft: DraftRead = {
  subject: { kind: "workflow", id: "workflow-1" },
  base: 3,
  changed: [],
  deleted: [],
  definitionChanged: true,
  revision: 4,
  updatedAt: "2026-12-01T09:00:00.000Z",
  updatedBy: "ada",
  liveOutdated: false,
};

/** Something typed on the page that can't be saved, as a workflow's page guards it. */
const Unfinished = () => {
  const leave = useLeaveUnsaved({ state: "stuck", onShow: () => {} });
  return <LeaveConfirmDialog {...leave} />;
};

/** Shows the bar for workflow-1, live at version 3 labelled `label`. */
const shown = async (
  label: string | null,
  {
    draftBlocked = false,
    reading = false,
    identity = ada,
    members = [],
    list = async () => await Promise.resolve(members),
    unfinished = false,
    triggers,
    asks,
    source = "{}",
    live = 3,
    worked,
  }: {
    draftBlocked?: boolean;
    /** Whether its draft is still being read. */
    reading?: boolean;
    identity?: Identity;
    members?: SubjectMember[];
    /** Core's answer to each read of whom it is shared with. */
    list?: () => Promise<SubjectMember[]>;
    unfinished?: boolean;
    /** What starts it, where the test says; and the fields its draft must be given. */
    triggers?: WorkflowTrigger[];
    asks?: string[];
    /** What its draft holds, where `triggers` are said. */
    source?: string;
    live?: number | null;
    /** The draft on its canvas, with what isn't saved yet. */
    worked?: Worked;
  } = {}
) => {
  const removed: string[] = [];
  const opened: string[] = [];
  const workflowResources = {
    startForm: async (_workflow: string, of: string) =>
      await Promise.resolve({
        version: null,
        args:
          of === "draft"
            ? {
                type: "object",
                properties: Object.fromEntries(
                  (asks ?? []).map((name) => [name, { type: "string" }])
                ),
                required: asks ?? [],
              }
            : null,
      }),
    members: {
      list,
      candidates: async () =>
        await Promise.resolve({
          people: [{ id: "bo", name: "Bo" }],
          teams: [{ id: "finance", name: "Finance" }],
        }),
      // A team only: Bo is refused.
      add: async (_workflow: string, { type }: { type: string }) => {
        await Promise.resolve();
        if (type === "person") {
          throw new Error("Bo can't be given access.");
        }
      },
      remove: async (_workflow: string, { id }: { id: string }) => {
        await Promise.resolve();
        removed.push(id);
      },
    },
  };
  const drafts = {
    check: async (): Promise<DraftCheck> => {
      await Promise.resolve();
      return { revision: 4, passed: true, problems: [] };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        drafts: typeof drafts;
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ drafts, workflowResources }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  // The shell, whose context names who is signed in, with Grasp's chat
  // beside the page, as the app's has it.
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  // Made here, not in Bar: the compiler lifts a callback of Bar's out of
  // `opened`'s reach.
  const workflow: PublishedWorkflow | undefined =
    triggers === undefined
      ? undefined
      : {
          id: "workflow-1",
          draft: {
            revision: 4,
            source,
            problems: [],
            diagram: { tasks: [] },
          },
          triggers: { state: "ready", data: triggers },
          startsWith: { inbox: "in@acme.test", args: null },
          catalog: new Map(),
          onOpen: (section) => {
            opened.push(section);
          },
          onFill: () => {
            // Goes to the canvas.
          },
          onStep: () => {
            // Goes to the canvas.
          },
        };
  const Bar = () => {
    const [shares, setShares] = useState(0);
    const read = useMembersRead({ kind: "workflow", id: "workflow-1" }, shares);
    return (
      <>
        <ShareWithTeam
          draft={reading ? undefined : draft}
          draftBlocked={draftBlocked}
          members={read}
          onShared={() => {
            setShares((before) => before + 1);
          }}
          running={false}
          {...(workflow === undefined ? {} : { workflow })}
          {...(worked === undefined ? {} : { worked })}
          shared={{
            subject: { kind: "workflow", id: "workflow-1" },
            name: "Invoices",
            owner: "ada",
            live,
            liveLabel: label,
          }}
        />
        {unfinished ? <Unfinished /> : null}
      </>
    );
  };
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: Bar,
  });
  // The workflows, where someone who lost this one is taken.
  const workflows = createRoute({
    getParentRoute: () => shell,
    path: "/workflows",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page, workflows])]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return { removed, router, opened };
};

/**
 * Presses the last button called `name`: the one on top. One that works
 * holds the words for when it failed too, after its name.
 */
const press = async (name: string): Promise<void> => {
  const found = [...document.querySelectorAll("button")].findLast((each) =>
    each.textContent.trim().startsWith(name)
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act(async () => {
    found.click();
    await settled();
  });
};

/** The buttons called `name`: by their word, or empty for an icon, and whether they are out of use. */
const named = (name: string) =>
  [...document.querySelectorAll("button")]
    .filter(
      (each) =>
        each.textContent.trim() === name ||
        each.getAttribute("aria-label") === name
    )
    .map((each) => ({
      word: each.textContent.trim(),
      disabled: each.disabled,
    }));

/** Opens Publish. */
const openPublish = async (): Promise<void> => {
  await press("Publish");
};

/** Where Publish says it stands: the words beside its dot, and what they mean. */
const stands = (): (string | undefined)[] =>
  ["h3", '[data-slot="popover-description"]'].map((part) =>
    document
      .querySelector(`[data-slot="popover-content"] ${part}`)
      ?.textContent.trim()
  );

/** An email trigger called `label` that fills in `fields`, on and allowed. */
const emailTrigger = (label: string, fields: string[]): WorkflowTrigger => ({
  id: label,
  kind: "email",
  config: {
    name: label,
    input: {
      fields: Object.fromEntries(fields.map((name) => [name, "/subject"])),
      defaults: {},
    },
  },
  owner: "ada",
  workflowId: "workflow-1",
  principal: "ada",
  enabled: true,
  createdAt: "2026-12-01T09:00:00.000Z",
  nextAt: null,
  address: "t-1@acme.test",
  source: null,
  stopped: false,
  start: "active",
  events: null,
  eventAction: null,
  eventDescription: null,
  eventChanged: false,
});

const finance: SubjectMember = {
  type: "team",
  id: "finance",
  name: "Finance",
  role: "user",
  addedBy: "ada",
  addedAt: "2026-12-01T09:00:00.000Z",
};

/** What the open panel says of who can open it: nobody else, that `failed`, or Finance. */
const access = (failed: string) => {
  const text =
    document.querySelector('[data-slot="popover-content"]')?.textContent ?? "";
  return {
    nobody: /Only its builders|Only you and the admins can open it/u.test(text),
    failed: text.includes(failed),
    named: text.includes("Finance"),
  };
};

/** Who can open it, as Share's choice has it: none while that isn't known. */
const chosen = (): string[] =>
  [
    ...document.querySelectorAll(
      '[data-slot="popover-content"] [aria-pressed="true"]'
    ),
  ].map((each) => each.textContent.trim());

/** Picks `name` in Share's field of whom to add. */
const pick = async (name: string): Promise<void> => {
  await act(async () => {
    const field = document.querySelector<HTMLElement>(
      "input[aria-label='Add people or teams']"
    );
    field?.focus();
    field?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    await settled();
  });
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>("[role=option]")]
      .find((each) => each.textContent.includes(name))
      ?.click();
    await settled();
  });
};

/** What of adding Finance and Bo Share still shows: Bo to add, why not, and how many have access. */
const left = () => ({
  bo: document.querySelector('button[aria-label="Remove Bo"]') !== null,
  why: document.body.textContent.includes("Bo can't be given access."),
  listed: document.querySelectorAll("[data-share-member]").length,
});

/** Core's answer while it is shared with nobody. */
const withNobody = async (): Promise<SubjectMember[]> =>
  await Promise.resolve([]);

/** Whether Publish can be pressed in its open panel. */
const publishes = (): boolean =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="popover-content"] button'
    ),
  ].some(
    (each) => each.textContent.startsWith("Publish changes") && !each.disabled
  );

/** Makes the window a phone's, as Damsko's Dialog has it. */
const onPhone = (): void => {
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = media(query);
    if (query === "(width < 40rem)") {
      Object.defineProperty(list, "matches", { value: true });
    }
    return list;
  });
};

/** The title of the sheet or dialog on top, and whether Publish hangs off its button instead. */
const surface = () => ({
  sheet: [...document.querySelectorAll('[data-slot="dialog-content"] h2')].map(
    ({ textContent }) => textContent
  ),
  popover: document.querySelector('[data-slot="popover-content"]') !== null,
});

const leave = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("Publish on a workflow's page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    leave();
  });

  it("names the version live by its label, as an App's", async () => {
    await shown("26.12.3");
    await openPublish();

    expect(stands()).toStrictEqual([
      "Unpublished changes",
      "26.12.3 stays live until you publish.",
    ]);
  });

  it.each([
    ["Publish", "Couldn't be read just now"],
    ["Share", "Grasp couldn't read who can open it."],
  ])(
    "says in %s that who can open it couldn't be read, never that nobody else can, and names them once read again",
    async (button, failed) => {
      let lost = true;
      await shown("26.12.3", {
        list: async () => {
          await Promise.resolve();
          if (lost) {
            throw new Error("Dropped");
          }
          return [finance];
        },
      });
      await press(button);
      const before = access(failed);
      lost = false;
      await press("Try again");

      expect({ before, after: access(failed) }).toStrictEqual({
        before: { nobody: false, failed: true, named: false },
        after: { nobody: false, failed: false, named: true },
      });
    }
  );

  it.each(["Publish", "Share"])(
    "says nothing in %s of who can open it while that is read",
    async (button) => {
      const { promise } = Promise.withResolvers<SubjectMember[]>();
      await shown("26.12.3", { list: async () => await promise });
      await press(button);

      expect(access("couldn't")).toStrictEqual({
        nobody: false,
        failed: false,
        named: false,
      });
    }
  );

  it("names in Publish whom it was shared with elsewhere since the page read them, says nothing of it until then, and waits for none of it to publish", async () => {
    const { promise, resolve } = Promise.withResolvers<SubjectMember[]>();
    let list = withNobody;
    await shown("26.12.3", { list: async () => await list() });
    // Another session shares it.
    list = async () => await promise;
    await openPublish();
    const reading = { ...access("Loading…"), publishes: publishes() };
    await act(async () => {
      resolve([finance]);
      await settled();
    });

    expect({ reading, after: access("Loading…") }).toStrictEqual({
      reading: { nobody: false, failed: true, named: false, publishes: true },
      after: { nobody: false, failed: false, named: true },
    });
  });

  it("names in Share, opened on its own, whom it was shared with elsewhere since the page read them, and says nothing of it until then", async () => {
    const { promise, resolve } = Promise.withResolvers<SubjectMember[]>();
    let list = withNobody;
    await shown("26.12.3", { list: async () => await list() });
    list = async () => await promise;
    await press("Share");
    const reading = { ...access("couldn't"), chosen: chosen() };
    await act(async () => {
      resolve([finance]);
      await settled();
    });

    expect({
      reading,
      after: { ...access("couldn't"), chosen: chosen() },
    }).toStrictEqual({
      reading: { nobody: false, failed: false, named: false, chosen: [] },
      after: {
        nobody: false,
        failed: false,
        named: true,
        chosen: ["People & teams"],
      },
    });
  });

  it("keeps in Share who is still to be added, and why they weren't, while whom it is shared with is read again", async () => {
    const { promise, resolve } = Promise.withResolvers<SubjectMember[]>();
    let list = withNobody;
    await shown("26.12.3", { list: async () => await list() });
    await press("Share");
    await press("People & teams");
    await pick("Finance");
    await pick("Bo");
    list = async () => await promise;
    await press("Add");
    const reading = left();
    await act(async () => {
      resolve([finance]);
      await settled();
    });

    expect({ reading, after: left() }).toStrictEqual({
      reading: { bo: true, why: true, listed: 0 },
      after: { bo: true, why: true, listed: 1 },
    });
  });

  it("takes back in Publish what it knew of who can open it where that can't be read again, and publishes all the same", async () => {
    let lost = false;
    await shown("26.12.3", {
      list: async () => {
        await Promise.resolve();
        if (lost) {
          throw new Error("Dropped");
        }
        return [];
      },
    });
    lost = true;
    await openPublish();

    expect({
      ...access("Couldn't be read just now"),
      publishes: publishes(),
    }).toStrictEqual({
      nobody: false,
      failed: true,
      named: false,
      publishes: true,
    });
  });

  it("keeps the latest of who can open it where an earlier read of it answers after", async () => {
    const answers: ((members: SubjectMember[]) => void)[] = [];
    let list = withNobody;
    await shown("26.12.3", { list: async () => await list() });
    list = async () => {
      const { promise, resolve } = Promise.withResolvers<SubjectMember[]>();
      answers.push(resolve);
      return await promise;
    };
    // Opened, closed and opened again, as it is shared in between.
    await openPublish();
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent.trim() === "Publish")
        ?.click();
      await settled();
    });
    const closed = !publishes();
    await openPublish();
    await act(async () => {
      answers.at(-1)?.([finance]);
      await settled();
      answers[0]?.([]);
      await settled();
    });

    expect({
      closed,
      asked: answers.length,
      ...access("Loading…"),
    }).toStrictEqual({
      closed: true,
      asked: 2,
      nobody: false,
      failed: false,
      named: true,
    });
  });

  it("names whom it is shared with once known, and says it is its builders' alone only then", async () => {
    await shown("26.12.3");
    await openPublish();
    const alone = document.querySelector(
      '[data-slot="popover-content"]'
    )?.textContent;

    expect(alone).toContain("Only its builders");
  });

  it("leads on to Share as a dialog, where a builder who stops all sharing is told theirs goes too, and leaves for the workflows", async () => {
    const { removed, router } = await shown("26.12.3", {
      identity: { ...ada, userId: "bo", email: "bo@acme.test", name: "Bo" },
      members: [
        {
          type: "person",
          id: "bo",
          name: "Bo",
          role: "builder",
          addedBy: "ada",
          addedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
    });
    await openPublish();
    await press("Who can open it");
    const title = document.querySelector(
      '[data-slot="dialog-content"] h2'
    )?.textContent;
    await press("Not shared");
    const told = document
      .querySelector('[role="alertdialog"]')
      ?.textContent.includes(
        "1 person or team can no longer open it, and that includes you."
      );
    await press("Stop sharing");

    expect({
      title,
      told,
      removed,
      at: router.state.location.pathname,
    }).toStrictEqual({
      title: "Share Invoices",
      told: true,
      removed: ["bo"],
      at: "/workflows",
    });
  });

  it("takes a builder who stopped all sharing to the workflows without asking about what they typed there", async () => {
    const { router } = await shown("26.12.3", {
      identity: { ...ada, userId: "bo", email: "bo@acme.test", name: "Bo" },
      members: [
        {
          type: "person",
          id: "bo",
          name: "Bo",
          role: "builder",
          addedBy: "ada",
          addedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
      unfinished: true,
    });
    await openPublish();
    await press("Who can open it");
    await press("Not shared");
    await press("Stop sharing");

    expect({
      at: router.state.location.pathname,
      asks: document.body.textContent.includes("Leave this page?"),
    }).toStrictEqual({ at: "/workflows", asks: false });
  });

  it("renders Share and Publish as text-only buttons on wide bars while keeping the narrow icon button", async () => {
    await shown("26.12.3");

    const buttons = [...document.querySelectorAll("button")];
    const share = buttons.find((each) => each.textContent.trim() === "Share");
    const publishWide = buttons.find(
      (each) => each.textContent.trim() === "Publish"
    );
    const publishNarrow = buttons.find(
      (each) =>
        each.textContent.trim() === "" &&
        each.getAttribute("aria-label") === "Publish"
    );

    expect({
      shareVariant: share?.dataset.variant,
      shareHasIcon: share?.querySelector("svg") !== null,
      publishVariant: publishWide?.dataset.variant,
      publishHasIcon: publishWide?.querySelector("svg") !== null,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowSize: publishNarrow?.dataset.size,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      shareVariant: "outline",
      shareHasIcon: false,
      publishVariant: "default",
      publishHasIcon: false,
      narrowVariant: "default",
      narrowSize: "icon-sm",
      narrowHasIcon: true,
    });
  });

  it("keeps wide Publish quiet and text-only while keeping the narrow icon when publishing is blocked", async () => {
    await shown("26.12.3", { draftBlocked: true });

    const buttons = [...document.querySelectorAll("button")];
    const publishWide = buttons.find(
      (each) => each.textContent.trim() === "Publish"
    );
    const publishNarrow = buttons.find(
      (each) =>
        each.textContent.trim() === "" &&
        each.getAttribute("aria-label") === "Publish"
    );

    expect({
      variant: publishWide?.dataset.variant,
      hasIcon: publishWide?.querySelector("svg") !== null,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      variant: "outline",
      hasIcon: false,
      narrowVariant: "outline",
      narrowHasIcon: true,
    });
  });

  it("warns before publishing which triggers don't fit what the draft asks for, and leads to them", async () => {
    const { opened } = await shown("26.12.3", {
      asks: ["subject", "amount"],
      triggers: [
        emailTrigger("Invoices", ["subject"]),
        emailTrigger("Totals", ["subject", "amount"]),
        { ...emailTrigger("Off", []), enabled: false },
      ],
    });
    await openPublish();
    const warning = [...document.querySelectorAll('[data-slot="alert"]')].find(
      (each) => each.textContent.includes("can’t start this version")
    )?.textContent;
    const publish = [...document.querySelectorAll("button")].findLast((each) =>
      each.textContent.startsWith("Publish")
    );
    await press("See what starts it");
    expect(warning).toContain("1 trigger can’t start this version");
    expect(warning).toContain(
      "Invoices: Nothing fills in Amount, so it can't start a run."
    );
    expect(warning).not.toContain("Totals");
    expect({ blocked: publish?.disabled, opened }).toStrictEqual({
      blocked: false,
      opened: ["triggers"],
    });
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  });

  it("says nothing of triggers that fit the draft", async () => {
    await shown("26.12.3", {
      asks: ["subject"],
      triggers: [emailTrigger("Invoices", ["subject"])],
    });
    await openPublish();

    expect(document.body.textContent).toContain("What starts it");
    expect(document.body.textContent).not.toContain("can’t start this version");
  });

  it("keeps Share in the bar and names Publish by word and as an icon, both out of use while the draft is read", async () => {
    await shown("26.12.3", { reading: true });
    expect({ share: named("Share"), publish: named("Publish") }).toStrictEqual({
      share: [{ word: "Share", disabled: false }],
      publish: [
        { word: "Publish", disabled: true },
        { word: "", disabled: true },
      ],
    });
  });

  it("is a sheet named after the workflow on a phone, which leads on to Share and back to its button", async () => {
    onPhone();
    await shown("26.12.3");
    await openPublish();
    const publish = surface();
    await press("Who can open it");
    const share = surface();
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[data-slot="dialog-content"] button[aria-label="Close"]'
        )
        ?.click();
      await settled();
    });
    const closed = surface();
    const back = document.activeElement?.textContent.trim();
    await openPublish();

    expect({ publish, share, closed, back, again: surface() }).toStrictEqual({
      publish: { sheet: ["Publish Invoices"], popover: false },
      share: { sheet: ["Share Invoices"], popover: false },
      closed: { sheet: [], popover: false },
      back: "Publish",
      again: { sheet: ["Publish Invoices"], popover: false },
    });
  });

  it.each([
    ["on a phone", onPhone, "dialog"],
    ["beside its button", () => {}, "popover"],
  ])(
    "says first that what is published waits for an admin, only where it surely does, %s",
    async (_where, sized, part) => {
      sized();
      const files = JSON.stringify({ bindings: { files: { made: {} } } });
      const connects = JSON.stringify({
        bindings: { connectors: { mail: {} } },
      });
      const said: (boolean | undefined)[] = [];
      for (const [live, source] of [
        [null, files],
        [3, connects],
        [3, files],
        [null, "{}"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one page after another
        await shown(null, { live, source, triggers: [] });
        // oxlint-disable-next-line no-await-in-loop -- one page after another
        await openPublish();
        said.push(
          document
            .querySelector(`[data-slot="${part}-description"]`)
            ?.textContent.includes(
              "What you publish needs admin approval before it can run."
            )
        );
        leave();
      }

      expect(said).toStrictEqual([true, true, false, false]);
    }
  );

  it("closes its sheet on a phone as it leads to what starts the workflow", async () => {
    onPhone();
    const { opened } = await shown("26.12.3", {
      asks: ["amount"],
      triggers: [emailTrigger("Invoices", [])],
    });
    await openPublish();
    const warned = document
      .querySelector('[data-slot="dialog-body"]')
      ?.textContent.includes("1 trigger can’t start this version");
    await press("See what starts it");

    expect({ warned, opened, left: surface().sheet }).toStrictEqual({
      warned: true,
      opened: ["triggers"],
      left: [],
    });
  });

  it.each([
    ["on a phone", onPhone],
    ["beside its button", () => {}],
  ])("leads to what isn't saved yet and closes, %s", async (_where, sized) => {
    sized();
    let shows = 0;
    await shown("26.12.3", {
      worked: {
        revision: 4,
        failed: false,
        unsaved: {
          state: "stuck",
          onShow: () => {
            shows += 1;
          },
        },
      },
    });
    await openPublish();
    await press("Show me");

    expect({ shows, left: surface() }).toStrictEqual({
      shows: 1,
      left: { sheet: [], popover: false },
    });
  });
});
