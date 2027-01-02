// @vitest-environment happy-dom
import type { CatalogEntry } from "@grasp-os/shared/connector-catalog";
import { appIdSchema } from "@grasp-os/shared/ids";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { WorkflowAction } from "@grasp-os/shared/workflow-actions";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Soul } from "../souls.ts";
import type { ActionChoice } from "../step-bindings.ts";
import { ActionsProvider } from "../workflow-actions.ts";
import type { ActionList, ActionSource } from "../workflow-actions.ts";
import { ActionPicker } from "./action-picker.tsx";
import { catalogOf } from "./step-app.tsx";

// The list a builder adds a step from, over a catalog as core answers it:
// an app's actions a press or a search away, what isn't connected or can't
// be used said and never added, and what fails told where it was chosen.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

const action = (more: Partial<WorkflowAction>): WorkflowAction => ({
  source: "native",
  connector: "microsoft-365",
  app: "Microsoft 365",
  action: "users.sendMail",
  description: "Sends a message from a mailbox, keeping a copy.",
  readOnly: false,
  connections: ["connection-1"],
  status: "available",
  ...more,
});

const catalog: ActionList = {
  actions: [
    action({}),
    action({
      action: "users.messages.list",
      description: "Lists the messages of a mailbox, newest first.",
      readOnly: true,
    }),
    action({
      action: "users.contacts.sync",
      description: "Syncs contacts.",
      status: "unsupported",
    }),
    action({
      connector: "google-workspace",
      app: "Google Workspace",
      action: "gmail.users.messages.send",
      connections: [],
      status: "needs_connection",
    }),
  ],
  apps: [{ id: appIdSchema.parse("app-1"), name: "Invoices" }],
};

const linear: CatalogEntry = {
  source: "connector",
  id: "linear",
  name: "Linear",
  categories: [],
  group: "Other",
  logo: null,
  auth: "managed",
  toolCount: null,
};

const ada: Soul = {
  teammateId: teammateIdSchema.parse("tm_00000000-0000-4000-8000-000000000001"),
  name: "Ada",
  role: "Answer Writer",
  hue: "leaf",
  shape: "oval",
  variant: null,
};

/** One made by its name and look alone. */
const bo: Soul = {
  ...ada,
  teammateId: teammateIdSchema.parse("tm_00000000-0000-4000-8000-000000000002"),
  name: "Bo",
  role: "",
};

const opened = async (more: Partial<ActionSource> = {}) => {
  const picked: ActionChoice[] = [];
  const prepared: string[] = [];
  const actions: ActionSource = {
    seen: () => null,
    soulsSeen: () => null,
    souls: async () => await Promise.resolve([]),
    list: async () => await Promise.resolve(catalog),
    functions: async () =>
      await Promise.resolve([
        { function: "fn_1", path: "invoices.record", readOnly: false },
      ]),
    prepare: async ({ action: name }) => {
      prepared.push(name);
      return await Promise.resolve({
        contract: `action/${name.toLowerCase()}`,
        title: "Microsoft 365",
      });
    },
    input: async () => await Promise.reject(new Error("Not asked here")),
    ...more,
  };
  await act$(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <ActionsProvider value={actions}>
          <ActionPicker
            catalog={catalogOf([linear])}
            lackOf={() => null}
            members={[]}
            onPick={(choice) => {
              picked.push(choice);
            }}
          >
            {() => <button type="button">Add</button>}
          </ActionPicker>
        </ActionsProvider>
      </I18nProvider>
    );
  });
  await act$(() => {
    document.querySelector("button")?.click();
  });
  return { picked, prepared };
};

/** Makes the window as narrow as a phone's, and counts who follows its width. */
const onPhone = (): { followed: () => number } => {
  let followed = 0;
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = media(query);
    if (query === "(width < 40rem)") {
      Object.defineProperty(list, "matches", { value: true });
      vi.spyOn(list, "addEventListener").mockImplementation(() => {
        followed += 1;
      });
    }
    return list;
  });
  return { followed: () => followed };
};

/** What the list opened in: a sheet's name, or beside its button. */
const surface = () => ({
  sheet: document
    .querySelector('[role="dialog"][aria-modal="true"]')
    ?.getAttribute("aria-label"),
  beside: document.querySelector('[data-slot="popover-content"]') !== null,
});

/** A step's panel, which takes focus as it opens, as the canvas's does from the keyboard. */
const StepPanel = () => {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // As in a browser: what a sheet makes inert takes no focus.
    if (panel.current?.closest("[inert]") === null) {
      panel.current.focus();
    }
  }, []);
  return <section aria-label="Step panel" ref={panel} tabIndex={-1} />;
};

const Canvas = () => {
  const [made, setMade] = useState(false);
  return (
    <>
      <ActionPicker
        catalog={catalogOf([])}
        lackOf={() => null}
        members={[]}
        onPick={() => {
          setMade(true);
        }}
      >
        {() => (
          <button aria-label="Add a step to Yes" type="button">
            +
          </button>
        )}
      </ActionPicker>
      <div>{made ? <StepPanel /> : null}</div>
    </>
  );
};

const focused = (): string | null | undefined =>
  document.activeElement?.getAttribute("aria-label");

const options = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[role='option']"),
];

const words = (): string[] => options().map((option) => option.textContent);

const choose = async (name: string): Promise<void> => {
  await act$(() => {
    options()
      .find((option) => option.textContent.startsWith(name))
      ?.click();
  });
};

/** The list's search field, which asks for what the list is opened to. */
const field = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>("input[aria-label='Search steps']");

/** The way back above the list, where it is opened to more. */
const way = (): HTMLButtonElement | undefined =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      "[data-slot='command'] > button"
    ),
  ][0];

/** Presses the way back, which takes focus as a press does. */
const back = async (): Promise<void> => {
  await act$(() => {
    way()?.focus();
    way()?.click();
  });
};

const search = async (text: string): Promise<void> => {
  const field$ = field();
  await act$(() => {
    if (field$ === null) {
      return;
    }
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field$, text);
    field$.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** The choices of which steps the list shows. */
const filters = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(
    "[aria-label='Kind of step'] button"
  ),
];

const narrow = async (name: string): Promise<void> => {
  await act$(() => {
    filters()
      .find(({ textContent }) => textContent === name)
      ?.click();
  });
};

/** What draws the tiles of these rows' marks in their colours, each once. */
const coloursOf = (rows: readonly HTMLElement[]): (string | undefined)[] => [
  ...new Set(
    rows.map(
      (row) =>
        [...row.querySelectorAll("svg")]
          .map((icon) => icon.closest("span[aria-hidden='true']"))
          .find((tile) => tile !== null)?.className
    )
  ),
];

describe("the action picker", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("works out what it lists only once it is opened, as one stands closed at every place a step can go", async () => {
    const lackOf = vi.fn<() => null>(() => null);
    await act$(() => {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <ActionPicker
            catalog={catalogOf([])}
            lackOf={lackOf}
            members={[]}
            onPick={() => {
              // Nothing is picked here.
            }}
          >
            {() => <button type="button">Add</button>}
          </ActionPicker>
        </I18nProvider>
      );
    });
    const closed = lackOf.mock.calls.length;
    await act$(() => {
      document.querySelector("button")?.click();
    });

    expect({
      closed,
      opened: lackOf.mock.calls.length > 0,
    }).toStrictEqual({ closed: 0, opened: true });
  });

  it("opens an app to its actions, goes back with the search keeping the keys, and adds one by the contract core made of it", async () => {
    const { picked, prepared } = await opened();
    const before = { way: way(), asks: field()?.placeholder };
    await choose("Microsoft 365");
    const inside = words();
    const opened$ = { way: way()?.textContent, asks: field()?.placeholder };
    await back();
    const backed = {
      way: way(),
      keys: document.activeElement === field(),
    };
    await choose("Microsoft 365");
    await choose("Sends a message");

    expect({
      before,
      opened: opened$,
      backed,
      inside,
      prepared,
      picked,
      closed: options().length === 0,
    }).toStrictEqual({
      before: { way: undefined, asks: "Search steps…" },
      opened: { way: "All steps", asks: "Search Microsoft 365…" },
      // Its way back went with it: the search has the keys.
      backed: { way: undefined, keys: true },
      inside: [
        "Sends a message from a mailbox",
        "Lists the messages of a mailbox",
        "Syncs contactsWorkflows can't use this one yet.",
      ],
      prepared: ["users.sendMail"],
      picked: [
        {
          kind: "action",
          contract: "action/users.sendmail",
          title: "Microsoft 365",
          action: "users.sendMail",
          called: "Sends a message from a mailbox",
          answersFile: false,
        },
      ],
      closed: true,
    });
  });

  it("lists the Souls that take work, found by name and by role, and asks the one chosen", async () => {
    const { picked } = await opened({
      souls: async () => await Promise.resolve([ada, bo]),
    });
    await search("answer writer");
    const byRole = words();
    await search("");
    await choose("Ask a Soul");
    const inside = words();
    await choose("Ada");

    expect({ byRole, inside, picked }).toStrictEqual({
      byRole: ["AdaAnswer Writer"],
      inside: ["AdaAnswer Writer", "BoNo set work yet"],
      picked: [{ kind: "teammate", teammate: ada, called: "Ask a Soul" }],
    });
  });

  it.each([
    ["none", [], "No Soul takes work now.", []],
    [
      "failed",
      "failed",
      "Try againYour Souls couldn't be loaded.",
      ["Try againYour Souls couldn't be loaded."],
    ],
  ] as const)(
    "says so in place of the Souls, and under a search: %s",
    async (_, souls, said, searched) => {
      await opened({
        souls: async () =>
          souls === "failed"
            ? await Promise.reject(new Error("Gone"))
            : await Promise.resolve(souls),
      });
      await choose("Ask a Soul");
      const inside = words();
      await back();
      await search("zebra");

      expect({ inside, searched: words() }).toStrictEqual({
        inside: [said],
        searched,
      });
    }
  );

  it("reads the Souls once they are asked for, says so to a search meanwhile, and shows those read last until then", async () => {
    let seen: Soul[] | null = null;
    let read = Promise.withResolvers<Soul[]>();
    let reads = 0;
    await opened({
      soulsSeen: () => seen,
      souls: async () => {
        reads += 1;
        return await read.promise;
      },
    });
    const before = reads;
    await search("ada");
    const loading = words();
    await act$(() => {
      seen = [ada];
      read.resolve([ada]);
    });
    const found = words();
    await search("");
    read = Promise.withResolvers();
    await choose("Ask a Soul");
    const again = words();
    read.resolve([]);

    expect({ before, loading, found, again }).toStrictEqual({
      before: 0,
      loading: ["Loading your Souls…"],
      found: ["AdaAnswer Writer"],
      again: ["AdaAnswer Writer"],
    });
  });

  it("finds an action by what it is for, and an app that isn't connected as just that", async () => {
    const { picked } = await opened();
    await search("send email");
    const sends = words();
    await search("linear");
    const unconnected = words();
    await choose("Linear");

    expect({ sends, unconnected, inside: words(), picked }).toStrictEqual({
      sends: [
        "Sends a message from a mailboxMicrosoft 365",
        "Google WorkspaceConnect it to use it here.",
      ],
      unconnected: ["LinearConnect it to use it here."],
      inside: ["Connect LinearThen its actions are ready to add here."],
      picked: [],
    });
  });

  it("leads with the steps of every day, then the apps, and has one way to connect the rest", async () => {
    await opened();
    const first = words();
    await choose("Connect an app");
    const unconnected = words();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened({
      list: async () =>
        await Promise.resolve({
          actions: catalog.actions.filter(
            ({ connections }) => connections.length === 0
          ),
          apps: [],
        }),
    });

    expect({
      first: first.slice(0, 9),
      unconnected,
      noneReady: words()[0],
    }).toStrictEqual({
      first: [
        "Ask AIReads, writes or decides for you.",
        "Ask a personSomeone approves or answers first.",
        "Search the BrainFinds what your company already knows.",
        "Prepare dataCalculates or combines text for later steps.",
        "Ask a SoulDrafts an email someone checks first.",
        "FilesReads a PDF or text, or saves text.",
        "Microsoft 3653 actions",
        "Invoices",
        "Connect an appSend email, update records and more.",
      ],
      unconnected: [
        "Google Workspace1 action",
        "See all appsFind and connect any other app.",
      ],
      noneReady: "Ask AIReads, writes or decides for you.",
    });
  });

  it("shows one group of steps at a press, still searches them all, and goes back to it", async () => {
    await opened();
    const offered = filters().map(({ textContent }) => textContent);
    await narrow("Logic");
    const logic = words();
    await search("send email");
    const searched = words();
    await search("");
    const again = words();
    await narrow("Apps");
    const apps = words();
    await choose("Microsoft 365");
    const inside = { back: way()?.textContent, filters: filters().length };
    await back();

    expect({
      offered,
      logic: logic.slice(0, 2),
      searched,
      kept: again,
      apps,
      inside,
      returned: words(),
    }).toStrictEqual({
      offered: ["All", "Apps", "Work", "Logic"],
      logic: [
        "BranchTakes one path or another, by a rule.",
        "LoopRepeats its steps for every item.",
      ],
      searched: [
        "Sends a message from a mailboxMicrosoft 365",
        "Google WorkspaceConnect it to use it here.",
      ],
      kept: logic,
      apps: [
        "Microsoft 3653 actions",
        "Invoices",
        "Connect an appSend email, update records and more.",
      ],
      inside: { back: "In your apps", filters: 0 },
      returned: apps,
    });
  });

  it("gives the keys back to the search after a mouse chose a group, not after a finger did", async () => {
    await opened();
    const held: (string | null | undefined)[] = [];
    for (const pointerType of ["mouse", "touch"]) {
      const logic = filters().at(-1);
      // oxlint-disable-next-line no-await-in-loop -- one press after another
      await act$(() => {
        logic?.dispatchEvent(
          new PointerEvent("click", { bubbles: true, pointerType })
        );
      });
      held.push(
        document.activeElement?.getAttribute("aria-label") ??
          document.activeElement?.textContent
      );
    }

    expect(held).toStrictEqual(["Search steps", "Logic"]);
  });

  it("marks every step of a group in that group's one colour", async () => {
    await opened();
    const colours = [
      ...document.querySelectorAll<HTMLElement>(
        "[role='listbox'] [role='group']"
      ),
    ].map((group) =>
      coloursOf([...group.querySelectorAll<HTMLElement>("[role='option']")])
    );
    const [work] = colours;
    await choose("Files");

    expect({
      perGroup: colours.map(({ length }) => length),
      apart: new Set(colours.flat()).size,
      files: coloursOf(options()),
    }).toStrictEqual({ perGroup: [1, 1, 1], apart: 3, files: work });
  });

  it("adds what an App and the run's files offer", async () => {
    const { picked } = await opened();
    await choose("Invoices");
    await choose("Record");
    await act$(() => {
      document.querySelector("button")?.click();
    });
    await search("attachment");
    await choose("Read a file");

    expect(picked).toStrictEqual([
      {
        kind: "function",
        app: "app-1",
        title: "Invoices",
        function: "fn_1",
        path: "invoices.record",
        called: "Record",
      },
      { kind: "files", action: "read", called: "Read a file" },
    ]);
  });

  it("searches every App's functions, opened before or not, and says which couldn't be", async () => {
    const asked: string[] = [];
    let away = true;
    await opened({
      functions: async (app) => {
        asked.push(app);
        return away
          ? await Promise.reject(new Error("Away"))
          : await Promise.resolve([
              { function: "fn_1", path: "invoices.record", readOnly: false },
            ]);
      },
    });
    await search("record");
    const failed = words();
    away = false;
    await choose("Search your Apps again");

    expect({ failed, again: words(), asked }).toStrictEqual({
      failed: ["Search your Apps againSome of them couldn't be searched."],
      again: ["RecordInvoices"],
      asked: ["app-1", "app-1"],
    });
  });

  it("opens many Apps from one row, finds each by a search too, and goes back to them from one", async () => {
    const apps = ["Invoices", "Ledger", "Payroll", "Contracts"].map(
      (name, index) => ({
        id: appIdSchema.parse(`app-${String(index + 1)}`),
        name,
      })
    );
    await opened({
      list: async () => await Promise.resolve({ actions: [], apps }),
    });
    const first = words().filter((each) => each.startsWith("Your Apps"));
    const listed = words().includes("Invoices");
    await search("ledger");
    const searched = words();
    await search("");
    await choose("Your Apps");
    const all = { rows: words(), asks: field()?.placeholder };
    await choose("Payroll");
    const inside = { way: way()?.textContent, asks: field()?.placeholder };
    await back();

    expect({
      first,
      listed,
      searched,
      all,
      inside,
      again: words(),
    }).toStrictEqual({
      first: ["Your Apps4 Apps"],
      listed: false,
      // The App, then what it does.
      searched: ["Ledger", "RecordLedger"],
      all: {
        rows: ["Invoices", "Ledger", "Payroll", "Contracts"],
        asks: "Search your Apps…",
      },
      inside: { way: "Your Apps", asks: "Search Payroll…" },
      again: all.rows,
    });
  });

  it("calls an App's functions by what they do, by their whole path where two end alike, and says whether they change anything", async () => {
    await opened({
      functions: async () =>
        await Promise.resolve([
          { function: "fn_1", path: "board.setStage", readOnly: false },
          { function: "fn_2", path: "deals.setStage", readOnly: false },
          { function: "fn_3", path: "notes.list", readOnly: true },
          { function: "fn_4", path: "archive", readOnly: true },
        ]),
    });
    await choose("Invoices");

    expect(words()).toStrictEqual([
      "Board set stageChanges something in Board.",
      "Deals set stageChanges something in Deals.",
      "ListLooks something up in Notes.",
      "ArchiveLooks something up.",
    ]);
  });

  it("stays open and says so where an action can't be added, and adds no step", async () => {
    const { picked } = await opened({
      prepare: async () =>
        await Promise.reject(
          workflowResourceErrors.create("workflow.action_unavailable")
        ),
    });
    await choose("Microsoft 365");
    await choose("Sends a message");

    expect([
      picked,
      document
        .querySelector("[data-slot='command']")
        ?.textContent.includes(
          "This action can't be used in a workflow now."
        ) ?? false,
    ]).toStrictEqual([[], true]);
  });

  it("offers the workflow's own steps while the apps can't be read, and reads them again", async () => {
    let reads = 0;
    await opened({
      list: async () => {
        reads += 1;
        return reads === 1
          ? await Promise.reject(new Error("Away"))
          : await Promise.resolve(catalog);
      },
    });
    const away = words();
    await choose("Try again");

    expect([
      away.includes("Try againYour apps couldn't be loaded."),
      away.some((each) => each.startsWith("Ask AI")),
      words().includes("Microsoft 3653 actions"),
    ]).toStrictEqual([true, true, true]);
  });

  it("is a sheet on a phone, with the same list, which leaves the keyboard down until it is searched", async () => {
    await opened();
    const wide = { ...surface(), rows: words(), focus: focused() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const { followed } = onPhone();
    const { picked } = await opened();
    const phone = { ...surface(), rows: words(), focus: focused() };
    await search("send email");
    await choose("Sends a message");

    expect({
      wide: { ...wide, rows: wide.rows.length > 0 },
      phone,
      picked: picked.map(({ kind }) => kind),
      followed: followed(),
      closed: options().length === 0,
    }).toStrictEqual({
      wide: {
        sheet: undefined,
        beside: true,
        rows: true,
        focus: "Search steps",
      },
      phone: {
        sheet: "Add step",
        beside: false,
        rows: wide.rows,
        focus: "Add step",
      },
      picked: ["action"],
      followed: 0,
      closed: true,
    });
  });

  it("gives focus back to its button as a phone's sheet is closed, and to the new step's panel once one is chosen", async () => {
    onPhone();
    await act$(() => {
      const host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Canvas />
        </I18nProvider>
      );
    });
    const add = document.querySelector("button");
    const after: (string | null | undefined)[] = [];
    const open = async () => {
      await act$(() => {
        // As Safari does, a press leaves the button without focus.
        add?.blur();
        add?.click();
      });
      await vi.waitFor(() => {
        expect(document.querySelector("[inert]")).not.toBeNull();
      });
    };
    await open();
    await act$(() => {
      document
        .querySelector<HTMLElement>(
          '[role="dialog"] button[aria-label="Close"]'
        )
        ?.click();
    });
    after.push(focused());
    await open();
    await act$(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    after.push(focused());
    await open();
    await choose("Wait");
    after.push(focused());

    expect(after).toStrictEqual([
      "Add a step to Yes",
      "Add a step to Yes",
      "Step panel",
    ]);
  });
});
