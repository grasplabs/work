// @vitest-environment happy-dom
import type { DraftCheck, DraftRead } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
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
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import type {
  PublishedWorkflow,
  PublishPart,
} from "../workflows/publish-facts.tsx";
import { useLeaveUnsaved } from "../workflows/use-leave-unsaved.ts";
import { WorkflowSection } from "../workflows/workflow-settings.tsx";
import type { WorkflowRead } from "../workflows/workflow-settings.tsx";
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

/** That draft with nothing changed over version 3. */
const unchanged: DraftRead = { ...draft, definitionChanged: false };

/** A step that asks AI for something. */
const aiStep: DiagramTask = {
  id: "read",
  pointer: "/steps/0",
  kind: "generate",
  label: "Read it",
  detail: null,
  guarded: false,
  app: null,
  scopes: [],
};

/** What the page read of workflow-1, live at version 3, for its builder. */
const settingsRead: WorkflowRead = {
  resource: {
    id: "workflow-1",
    namespace: "acme",
    name: "invoices",
    title: "Invoices",
    owner: "ada",
    currentVersion: 3,
    liveLabel: "26.12.3",
    role: "builder",
    paused: false,
    createdAt: "2026-12-01T09:00:00.000Z",
  },
  savedAt: null,
  versions: { state: "ready", data: [] },
  params: { state: "ready", data: { revision: 0, params: [] } },
  state: undefined,
  triggers: { state: "ready", data: [] },
  startsWith: { inbox: "in@acme.test", args: null },
  askable: { state: "ready", data: false },
  names: { me: "ada", people: new Map() },
  who: [],
  identity: { userId: "ada", role: "builder" },
  admin: false,
  waitingAccess: undefined,
  onAccessChanged: () => {
    // Nothing is approved here.
  },
  status: "Live",
  pause: null,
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
    reading = false,
    identity = ada,
    members = [],
    list = async () => await Promise.resolve(members),
    unfinished = false,
    triggers,
    asks,
    source = "{}",
    live = 3,
    drafted = draft,
    draftBlocked = false,
    running = false,
    discard = async () => {
      await Promise.resolve();
    },
    worked,
    check = (revision) => ({ revision, passed: true, problems: [] }),
    renderPart = (part) => <button type="button">{`Set ${part}`}</button>,
  }: {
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
    /** Its draft, until it is discarded. */
    drafted?: DraftRead;
    /** Whether its canvas knows its draft fails its check. */
    draftBlocked?: boolean;
    /** Whether Grasp works on it. */
    running?: boolean;
    /** Core's answer to discarding the draft over `revision`: once it answers, nothing is changed. */
    discard?: (revision: number) => Promise<void>;
    /** The draft on its canvas, with what isn't saved yet. */
    worked?: Worked;
    /** Core's answer to each check of the draft at `revision`. */
    check?: (revision: number) => DraftCheck;
    /** What a part holds, set by its page: a button named after it, unless said. */
    renderPart?: PublishedWorkflow["renderPart"];
  } = {}
) => {
  const removed: string[] = [];
  /** The parts its page was told were left. */
  const partsLeft: PublishPart[] = [];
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
  /** The draft as core has it, which the page reads as it is told to. */
  const kept = { draft: drafted };
  /** Every revision a discard was asked over. */
  const discards: number[] = [];
  const drafts = {
    discard: async (_subject: unknown, revision: number): Promise<void> => {
      discards.push(revision);
      // As core: a draft written since is not discarded.
      if (revision !== kept.draft.revision) {
        throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
      }
      await discard(revision);
      kept.draft = {
        ...kept.draft,
        definitionChanged: false,
        revision: revision + 1,
      };
    },
    check: async (): Promise<DraftCheck> => {
      await Promise.resolve();
      return check(kept.draft.revision);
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
  const workflow: Omit<PublishedWorkflow, "onOpen"> | undefined =
    triggers === undefined
      ? undefined
      : {
          id: "workflow-1",
          draft: {
            revision: 4,
            source,
            problems: [],
            // One step that asks AI, so it says what it may use.
            diagram: { tasks: [aiStep] },
          },
          triggers: { state: "ready", data: triggers },
          startsWith: { inbox: "in@acme.test", args: null },
          catalog: new Map(),
          // The part itself is its page's: what the panel does round it is tested here.
          renderPart,
          onPartLeft: (part) => {
            partsLeft.push(part);
          },
          onFill: () => {
            // Goes to the canvas.
          },
          onStep: () => {
            // Goes to the canvas.
          },
        };
  /** What the page hears while it is open: its draft written, Grasp at work, something typed. */
  interface Now {
    running: boolean;
    worked: Worked | undefined;
    live: number | null;
    draftBlocked: boolean;
  }
  const heard: { hears: (now: Partial<Now>) => void } = { hears: () => {} };
  const Bar = () => {
    const [now, setNow] = useState<Now>({
      running,
      worked,
      live,
      draftBlocked,
    });
    const [shares, setShares] = useState(0);
    const [drafting, setDrafting] = useState(kept.draft);
    const read = useMembersRead({ kind: "workflow", id: "workflow-1" }, shares);
    useEffect(() => {
      heard.hears = (news) => {
        setNow((before) => ({ ...before, ...news }));
        setDrafting(kept.draft);
      };
    }, []);
    return (
      <>
        <ShareWithTeam
          draft={reading ? undefined : drafting}
          draftBlocked={now.draftBlocked}
          members={read}
          onShared={() => {
            setShares((before) => before + 1);
            setDrafting(kept.draft);
          }}
          running={now.running}
          {...(workflow === undefined ? {} : { workflow })}
          {...(now.worked === undefined ? {} : { worked: now.worked })}
          shared={{
            subject: { kind: "workflow", id: "workflow-1" },
            name: "Invoices",
            owner: "ada",
            live: now.live,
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
  /** The page hears `now`, and of its draft as someone wrote it since, if they did. */
  const hears = async (
    now: Partial<Now>,
    written?: DraftRead
  ): Promise<void> => {
    await act(async () => {
      kept.draft = written ?? kept.draft;
      heard.hears(now);
      await settled();
    });
  };
  return { removed, router, partsLeft, discards, hears };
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
    // As a press does, so what opens gives focus back to it.
    found.focus();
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
      disabled: each.disabled || each.getAttribute("aria-disabled") === "true",
    }));

/** Opens Publish. */
const openPublish = async (): Promise<void> => {
  await press("Publish");
};

/** What the open panel, or a phone's sheet, holds: its title, what takes its place for a part of the workflow, and what has focus. */
const panel = () => {
  const held = document.querySelector(
    '[data-slot="popover-content"], [data-slot="dialog-content"]'
  );
  const active = document.activeElement;
  return held === null
    ? null
    : {
        title: held.querySelector("h2")?.textContent,
        part:
          [...held.querySelectorAll("button")].find((each) =>
            each.textContent.startsWith("Set ")
          )?.textContent ?? null,
        focus: active?.getAttribute("aria-label") ?? active?.textContent.trim(),
      };
};

/** Presses the button named `label` by its icon alone, in the open panel. */
const pressIcon = async (label: string): Promise<void> => {
  await act(async () => {
    document
      .querySelector<HTMLElement>(
        `:is([data-slot="popover-content"], [data-slot="dialog-content"]) button[aria-label="${label}"]`
      )
      ?.click();
    await settled();
  });
};

/** Presses Escape where focus is. */
const escape = async (): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    await settled();
  });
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

/** Whether Publish, by its word in the bar, says with a dot that something holds it up. */
const dotted = (): boolean =>
  [...document.querySelectorAll("button")].some(
    (each) =>
      each.textContent.trim() === "Publish" &&
      each.querySelector('[data-slot="badge"]') !== null
  );

/** Publish in the bar: by its word, then by its icon, which show at different widths. */
const publishButtons = (): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (each) =>
      each.textContent.trim() === "Publish" ||
      each.getAttribute("aria-label") === "Publish"
  );

/** How Publish looks in the bar: marked as held up or not, and whether highlighted. */
const looks = () => ({
  dotted: dotted(),
  variants: publishButtons().map((each) => each.dataset.variant),
});

/** Whether focus is in the open panel or sheet, or on the button it hangs off, not lost to the page. */
const focusInPublish = (): boolean => {
  const { activeElement } = document;
  return (
    publishButtons().some((each) => each === activeElement) ||
    document
      .querySelector(
        '[data-slot="popover-content"], [data-slot="dialog-content"]'
      )
      ?.contains(activeElement) === true
  );
};

/** The panel's or sheet's actions by their words, in order, and whether each is out of use. */
const actions = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      ':is([data-slot="popover-footer"], [data-slot="dialog-footer"]) button'
    ),
  ].map((each) => ({ word: each.textContent.trim(), off: each.disabled }));

/** Whether it asks before discarding, over the panel or sheet it was asked in, and what has focus. */
const asking = () => ({
  asks: document.body.textContent.includes("Discard all unpublished changes?"),
  open: panel() !== null,
  focus: document.activeElement?.textContent.trim(),
});

/**
 * Gives the page the browser's top layer, which happy-dom lacks, so a question
 * asked from Publish's popover stays inside it, as in a browser.
 */
const withTopLayer = (): void => {
  const page = HTMLElement.prototype;
  for (const name of ["showPopover", "hidePopover"] as const) {
    Object.defineProperty(page, name, {
      configurable: true,
      value: vi.fn<() => void>(),
    });
  }
  onTestFinished(() => {
    Reflect.deleteProperty(page, "showPopover");
    Reflect.deleteProperty(page, "hidePopover");
  });
};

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

/** A ResizeObserver that reports each box as it is observed, as a browser's does after layout. */
class ToldAtOnce implements ResizeObserver {
  readonly #told: ResizeObserverCallback;
  constructor(told: ResizeObserverCallback) {
    this.#told = told;
  }
  observe(): void {
    this.#told([], this);
  }
  // oxlint-disable-next-line class-methods-use-this -- nothing is kept
  unobserve(): void {
    // Nothing is kept.
  }
  // oxlint-disable-next-line class-methods-use-this -- nothing is kept
  disconnect(): void {
    // Nothing is kept.
  }
}

/** What scrolls in the open panel and is a stop for the keyboard, by name; not the library's own body round it. */
const regions = (): (string | null)[] =>
  [
    ...document.querySelectorAll(
      '[data-slot="popover-content"] [role="region"][tabindex="0"]:not([data-slot="popover-body"])'
    ),
  ].map((each) => each.getAttribute("aria-label"));

/** Lets the library check the names of what has a tooltip, which it does a task later. */
const checked = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<null>();
    setTimeout(() => {
      resolve(null);
    }, 0);
    await promise;
  });
};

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
    vi.unstubAllGlobals();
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
    await press("Who can use it");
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
    await press("Who can use it");
    await press("Not shared");
    await press("Stop sharing");

    expect({
      at: router.state.location.pathname,
      asks: document.body.textContent.includes("Leave this page?"),
    }).toStrictEqual({ at: "/workflows", asks: false });
  });

  it("renders Share and Publish by their words on wide bars while keeping the narrow icon button", async () => {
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
      publishVariant: publishWide?.dataset.variant,
      publishHasIcon: publishWide?.querySelector("svg") !== null,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowSize: publishNarrow?.dataset.size,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      shareVariant: "outline",
      publishVariant: "default",
      publishHasIcon: false,
      narrowVariant: "default",
      narrowSize: "icon-sm",
      narrowHasIcon: true,
    });
  });

  it("marks Publish with a dot while something holds its changes up, quiet as with none, and with an icon where it is narrow", async () => {
    await shown("26.12.3");
    const ready = dotted();
    leave();
    await shown("26.12.3", { drafted: unchanged, draftBlocked: true });
    const nothing = dotted();
    leave();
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
      ready,
      nothing,
      blocked: dotted(),
      variant: publishWide?.dataset.variant,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      ready: false,
      nothing: false,
      blocked: true,
      variant: "outline",
      narrowVariant: "outline",
      narrowHasIcon: true,
    });
  });

  it("warns before publishing which triggers don't fit what the draft asks for, and leads to them", async () => {
    await shown("26.12.3", {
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
    await press("See when it runs");
    expect(warning).toContain("1 trigger can’t start this version");
    expect(warning).toContain(
      "Invoices: Nothing fills in Amount, so it can't start a run."
    );
    expect(warning).not.toContain("Totals");
    expect({ blocked: publish?.disabled, ...panel() }).toStrictEqual({
      blocked: false,
      title: "When it runs",
      part: "Set triggers",
      focus: "Back",
    });
  });

  it.each([
    ["on a phone", onPhone],
    ["beside its button", () => {}],
  ])(
    "opens each part of the workflow in its own place, and goes back to the row it came from, read again, %s",
    async (_where, sized) => {
      sized();
      let reads = 0;
      await shown("26.12.3", {
        triggers: [],
        list: async () => {
          reads += 1;
          return await Promise.resolve([finance]);
        },
      });
      await openPublish();
      const went = [];
      for (const row of ["When it runs", "Who can use it"]) {
        // oxlint-disable-next-line no-await-in-loop -- one part after another
        await press(row);
        const inside = panel();
        const before = reads;
        // oxlint-disable-next-line no-await-in-loop -- one part after another
        await pressIcon("Back");
        went.push({ inside, back: panel(), again: reads > before });
      }

      expect(went).toStrictEqual([
        {
          inside: {
            title: "When it runs",
            part: "Set triggers",
            focus: "Back",
          },
          back: {
            title: "Publish Invoices",
            part: null,
            focus: "When it runs",
          },
          again: true,
        },
        {
          inside: {
            title: "Who can use it",
            part: "Set sharing",
            focus: "Back",
          },
          back: {
            title: "Publish Invoices",
            part: null,
            focus: "Who can use it",
          },
          again: true,
        },
      ]);
    }
  );

  it.each([
    ["on a phone", onPhone],
    ["beside its button", () => {}],
  ])(
    "takes Escape back from a part first, then closes, and opens on Publish again once closed from a part, %s",
    async (_where, sized) => {
      sized();
      const { partsLeft } = await shown("26.12.3", {
        triggers: [],
        members: [finance],
      });
      await openPublish();
      await press("When it runs");
      await escape();
      const once = panel();
      await escape();
      const twice = panel();
      await openPublish();
      await press("Who can use it");
      await pressIcon("Close");
      const closed = panel();
      await openPublish();

      expect({
        once: [once?.title, once?.focus],
        twice,
        closed,
        again: [panel()?.title, panel()?.part],
        // The page hears of each, to read again what it may have changed.
        partsLeft,
      }).toStrictEqual({
        once: ["Publish Invoices", "When it runs"],
        twice: null,
        closed: null,
        again: ["Publish Invoices", null],
        partsLeft: ["triggers", "sharing"],
      });
    }
  );

  it("copies a workflow's link from Who can use it on a phone, whose bar has no Share", async () => {
    onPhone();
    const copied: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
      async (text) => {
        await Promise.resolve();
        copied.push(text);
      }
    );
    await shown("26.12.3", {
      triggers: [],
      members: [finance],
      renderPart: (part) => (
        <WorkflowSection read={settingsRead} section={part} />
      ),
    });
    await openPublish();
    await press("Who can use it");
    await press("Copy link");

    expect({ title: panel()?.title, copied }).toStrictEqual({
      title: "Who can use it",
      copied: [`${window.location.origin}/workflows/workflow-1`],
    });
  });

  it.each([
    [
      "a menu",
      "menu",
      <DropdownMenu key="menu">
        <DropdownMenuTrigger>Change</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Turn off</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    ],
    [
      "a question",
      "alertdialog",
      <AlertDialog key="question">
        <AlertDialogTrigger>Change</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn it off?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    ],
  ])(
    "closes %s opened in a part alone on Escape, and goes back from the part only on the next",
    async (_what, role, held) => {
      const open = (): boolean =>
        document.querySelector(`[role="${role}"]:not([data-closed])`) !== null;
      await shown("26.12.3", { triggers: [], renderPart: () => held });
      await openPublish();
      await press("When it runs");
      await press("Change");
      const opened = { layer: open(), title: panel()?.title };
      await escape();
      const once = { layer: open(), title: panel()?.title };
      await escape();

      expect({
        opened,
        once,
        twice: { layer: open(), title: panel()?.title },
      }).toStrictEqual({
        opened: { layer: true, title: "When it runs" },
        once: { layer: false, title: "When it runs" },
        twice: { layer: false, title: "Publish Invoices" },
      });
    }
  );

  it("shows of what a first version may use only what it works with, and nothing a live version alone has", async () => {
    const parts: PublishPart[] = [];
    await shown(null, {
      live: null,
      triggers: [],
      renderPart: (part) => {
        parts.push(part);
        return null;
      },
    });
    await openPublish();
    await press("What it may use");
    const says = document.querySelector(
      '[data-slot="popover-content"]'
    )?.textContent;

    expect(says).toContain("Used by this versionAI");
    expect(says).toContain(
      "Permissions, apps, and run files show once published."
    );
    expect(parts).toStrictEqual([]);
  });

  it("makes what scrolls in it a named stop for the keyboard only where there is more of it than shows", async () => {
    const stops: Record<string, unknown> = {};
    for (const [room, height] of [
      ["enough", 400],
      ["short", 900],
    ] as const) {
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        400
      );
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
        height
      );
      vi.stubGlobal("ResizeObserver", ToldAtOnce);
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown("26.12.3", { triggers: [] });
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await openPublish();
      const publish = regions();
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await press("When it runs");
      stops[room] = { publish, part: regions() };
      leave();
    }

    expect(stops).toStrictEqual({
      enough: { publish: [], part: [] },
      short: { publish: ["Publish Invoices"], part: ["When it runs"] },
    });
  });

  it("names everything a tooltip describes, and gives none to a button nobody can reach", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {
      // Read below.
    });
    await shown("26.12.3", { reading: true, draftBlocked: true });
    await checked();
    leave();
    await shown("26.12.3", { triggers: [], members: [finance] });
    await openPublish();
    await checked();
    await press("When it runs");
    await checked();

    expect(
      warned.mock.calls.filter(([said]) => String(said).includes("[ui-sdk]"))
    ).toStrictEqual([]);
  });

  it("says nothing of triggers that fit the draft", async () => {
    await shown("26.12.3", {
      asks: ["subject"],
      triggers: [emailTrigger("Invoices", ["subject"])],
    });
    await openPublish();

    expect(document.body.textContent).toContain("When it runs");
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
    await press("Who can use it");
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

  it.each([
    ["on a phone", onPhone],
    ["beside its button", withTopLayer],
  ])(
    "discards its changes once confirmed, and comes back to where it was asked when they are kept, %s",
    async (_where, sized) => {
      sized();
      const discarded: number[] = [];
      await shown("26.12.3", {
        discard: async (revision) => {
          await Promise.resolve();
          discarded.push(revision);
        },
      });
      await openPublish();
      const offered = actions();
      await press("Discard");
      const asked = asking();
      await press("Cancel");
      const cancelled = asking();
      await press("Discard");
      await escape();
      const escaped = asking();
      const kept = [...discarded];
      await press("Discard");
      await press("Discard changes");

      expect({
        offered,
        asked,
        cancelled,
        escaped,
        kept,
        discarded,
        after: asking(),
        publish: [...document.querySelectorAll("button")].find(
          (each) => each.textContent.trim() === "Publish"
        )?.dataset.variant,
      }).toStrictEqual({
        offered: [
          { word: "Discard", off: false },
          { word: "Publish changes", off: false },
        ],
        asked: { asks: true, open: true, focus: "Cancel" },
        cancelled: { asks: false, open: true, focus: "Discard" },
        escaped: { asks: false, open: true, focus: "Discard" },
        kept: [],
        discarded: [4],
        after: { asks: false, open: false, focus: "Publish" },
        publish: "outline",
      });
    }
  );

  it.each([
    ["on a phone", onPhone],
    ["beside its button", withTopLayer],
  ])(
    "says why its changes couldn't be discarded where it was asked, and discards them when tried again, %s",
    async (_where, sized) => {
      sized();
      let refuses = true;
      await shown("26.12.3", {
        discard: async () => {
          await Promise.resolve();
          if (refuses) {
            throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
          }
        },
      });
      const why =
        "Someone else changed this at the same time. Check the changes, then try again.";
      await openPublish();
      await press("Discard");
      await press("Discard changes");
      const refused = {
        open: panel() !== null,
        says: document.body.textContent.includes(why),
        actions: actions(),
      };
      refuses = false;
      await press("Discard");
      await press("Discard changes");

      expect({
        refused,
        open: panel() !== null,
        says: document.body.textContent.includes(why),
      }).toStrictEqual({
        refused: {
          open: true,
          says: true,
          actions: [
            { word: "Discard", off: false },
            { word: "Publish changes", off: false },
          ],
        },
        open: false,
        says: false,
      });
    }
  );

  it.each([
    ["on a phone", onPhone],
    ["beside its button", withTopLayer],
  ])(
    "never discards what was written while it asked: it says so, and asks again over what is there now, %s",
    async (_where, sized) => {
      sized();
      const { discards, hears } = await shown("26.12.3");
      await openPublish();
      await press("Discard");
      await hears({}, { ...draft, revision: 5 });
      await press("Discard changes");
      const refused = {
        discards: [...discards],
        open: panel() !== null,
        says: document.body.textContent.includes(
          "Someone else changed this at the same time. Check the changes, then try again."
        ),
        actions: actions(),
      };
      await press("Discard");
      await press("Discard changes");

      expect({ refused, discards, open: panel() !== null }).toStrictEqual({
        refused: {
          discards: [4],
          open: true,
          says: true,
          actions: [
            { word: "Discard", off: false },
            { word: "Publish changes", off: false },
          ],
        },
        discards: [4, 5],
        open: false,
      });
    }
  );

  const saving: Worked = {
    revision: 4,
    failed: false,
    unsaved: { state: "saving", onShow: () => {} },
  };

  it.each([
    ["Grasp starts on it, on a phone", onPhone, { running: true }],
    ["Grasp starts on it, beside its button", withTopLayer, { running: true }],
    ["something is being saved, on a phone", onPhone, { worked: saving }],
    [
      "something is being saved, beside its button",
      withTopLayer,
      { worked: saving },
    ],
  ])(
    "takes the question back once %s, discards nothing, keeps focus in Publish and doesn't ask again by itself",
    async (_when, sized, now) => {
      sized();
      const { discards, hears } = await shown("26.12.3");
      await openPublish();
      await press("Discard");
      const asked = asking().asks;
      // As it was drawn, pressed as the news lands.
      const confirm = [...document.querySelectorAll("button")].find(
        (each) => each.textContent.trim() === "Discard changes"
      );
      await hears(now);
      await act(async () => {
        confirm?.click();
        await settled();
      });
      const held = {
        ...asking(),
        focus: focusInPublish(),
        actions: actions(),
      };
      await hears({ running: false, worked: undefined });

      expect({
        asked,
        held,
        after: { asks: asking().asks, actions: actions() },
        discards,
      }).toStrictEqual({
        asked: true,
        held: {
          asks: false,
          open: true,
          focus: true,
          actions: [
            { word: "Discard", off: true },
            { word: "Publish changes", off: true },
          ],
        },
        after: {
          asks: false,
          actions: [
            { word: "Discard", off: false },
            { word: "Publish changes", off: false },
          ],
        },
        discards: [],
      });
    }
  );

  it.each([
    ["on a phone", onPhone],
    ["beside its button", withTopLayer],
  ])(
    "takes the question back once nothing is left to discard, and keeps focus in Publish, %s",
    async (_where, sized) => {
      sized();
      const { discards, hears } = await shown("26.12.3");
      await openPublish();
      await press("Discard");
      // Someone else publishes it.
      await hears({ live: 4 }, { ...unchanged, base: 4, revision: 5 });

      expect({
        ...asking(),
        focus: focusInPublish(),
        actions: actions(),
        discards,
      }).toStrictEqual({
        asks: false,
        open: true,
        focus: true,
        actions: [{ word: "Publish", off: true }],
        discards: [],
      });
    }
  );

  it("is quiet while Grasp works on it: neither highlighted nor marked as held up", async () => {
    const { hears } = await shown("26.12.3", { running: true });
    const working = looks();
    await hears({ running: true, draftBlocked: true });
    const fixing = looks();
    await hears({ running: false, draftBlocked: true });
    const stillBlocked = looks();
    await hears({ running: false, draftBlocked: false });

    expect({ working, fixing, stillBlocked, done: looks() }).toStrictEqual({
      working: { dotted: false, variants: ["outline", "outline"] },
      fixing: { dotted: false, variants: ["outline", "outline"] },
      stillBlocked: { dotted: true, variants: ["outline", "outline"] },
      done: { dotted: false, variants: ["default", "default"] },
    });
  });

  it.each([
    ["by its word", 0],
    ["by its icon", 1],
  ])(
    "keeps focus on Publish, %s, as the check it starts finds something, and as that is put right",
    async (_which, at) => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {
        // Read below.
      });
      let passed = false;
      const { hears } = await shown("26.12.3", {
        check: (revision) => ({
          revision,
          passed,
          problems: passed ? [] : [{ at: null, line: null, message: "Broken" }],
        }),
      });
      const publish = publishButtons()[at];
      /** Where focus is, and what the button says besides its name. */
      const held = () => ({
        focused: document.activeElement === publish,
        kept: publishButtons()[at] === publish,
        blocked: dotted(),
        // Never the words of a tooltip that isn't there.
        described: document.querySelector(
          `[id="${publish?.getAttribute("aria-describedby") ?? "none"}"]`
        )?.textContent,
      });
      const before = dotted();
      await act(async () => {
        publish?.focus();
        await settled();
      });
      await checked();
      const found = held();
      passed = true;
      await hears({}, { ...draft, revision: 5 });
      await act(async () => {
        publish?.dispatchEvent(
          new PointerEvent("pointerover", { bubbles: true })
        );
        await settled();
      });
      await checked();

      expect({
        before,
        found,
        right: held(),
        warned: warned.mock.calls.filter(([said]) =>
          String(said).includes("[ui-sdk]")
        ),
      }).toStrictEqual({
        before: false,
        found: {
          focused: true,
          kept: true,
          blocked: true,
          described: "Open Publish to see what’s holding it up.",
        },
        right: {
          focused: true,
          kept: true,
          blocked: false,
          described: undefined,
        },
        warned: [],
      });
    }
  );

  it("offers Discard only over a live version something changed since, out of use while Grasp works on it or something isn't saved yet", async () => {
    const offers: Record<string, unknown> = {};
    for (const [name, options] of Object.entries({
      neverLive: { live: null },
      nothingChanged: { drafted: unchanged },
      working: { running: true },
      unsaved: {
        worked: {
          revision: 4,
          failed: false,
          unsaved: { state: "typing", onShow: () => {} },
        },
      },
    } satisfies Record<string, Parameters<typeof shown>[1]>)) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await shown("26.12.3", options);
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await openPublish();
      offers[name] = actions();
      leave();
    }

    expect(offers).toStrictEqual({
      neverLive: [{ word: "Publish", off: false }],
      nothingChanged: [{ word: "Publish", off: true }],
      working: [
        { word: "Discard", off: true },
        { word: "Publish changes", off: true },
      ],
      unsaved: [
        { word: "Discard", off: true },
        { word: "Publish changes", off: true },
      ],
    });
  });
});
