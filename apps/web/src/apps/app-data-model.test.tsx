// @vitest-environment happy-dom
import type {
  DataModel,
  DataModelChange,
  DataModelField,
  IndexUse,
  DefinitionPlan,
} from "@grasp-os/shared/data-model";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AppDataModel } from "./app-data-model.tsx";
import { planLines } from "./data-model-changes.tsx";
import type { ModelChange, ModelOperation } from "./data-model-changes.tsx";

// An App's data model in its workspace's Data view (app-data-model.tsx),
// against core's `apps.dataModel` and `apps.define` as the page
// reaches them: what a person does becomes the definition's own
// operations, each previewed first, and what publishing does to the
// records the App holds is said before a change that needs a value,
// retypes or removes. Core applies the operations and plans them (core's
// draft-data-model.test.ts); here it answers as a test scripts it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** How many times the person asked the App's chat for test data. */
let fills = 0;

/** The pages of test records read, by the cursor each was read from. */
let recordReads: (string | null)[] = [];

/** That the test data was emptied as the data model changed, as core says. */
let emptied: { id: string; tables: string[] } | null = null;

/** Whether the next read of the first page of test records fails, once. */
let failFirstPage = false;

/** Whether reading the draft's data model fails. */
let failModel = false;

/** Moves the draft on elsewhere (to `model`, if given), which the page then hears. */
let moveDraft: (model?: DataModel) => void = () => {
  throw new Error("Nothing shown");
};
/** Whether core refuses to reset the test data. */
let refuseReset = false;

/** Starts or ends the chat's agent's turn on the Data view shown. */
let agentTurn: (running: boolean) => void = () => {
  throw new Error("Nothing is shown");
};

const nothingPlanned: DefinitionPlan = {
  accepted: true,
  addedTables: [],
  addedFields: [],
  widenedFields: [],
  checks: [],
  keptTables: [],
  keptFields: [],
  accessChanges: [],
  sensitiveTables: [],
  renamedTables: [],
  renamedFields: [],
  refused: [],
};

const text = (name: string, required = false): DataModelField => ({
  id: `id-${name}`,
  name,
  type: { kind: "text", trim: false, min: null, max: null },
  required,
  code: "v.string()",
  nullable: false,
  defaultCode: null,
});

/** The notes table: a required title, and an optional status. */
const notesTable = (): DataModel["tables"][number] => ({
  id: "notes",
  name: "notes",
  fields: [text("title", true), text("status")],
  indexes: [],
  searchIndex: null,
  sensitive: false,
  access: {
    read: "appMembers",
    write: "appMembers",
    rows: { read: [], write: [] },
  },
});

/** A model of the notes table alone. */
const notesModel = (): DataModel => ({
  tables: [notesTable()],

  bindings: [],
});

/** Core's answer for an operation: the model and plan after it, or a problem. */
type Answer = (
  operation: ModelOperation,
  model: DataModel
) =>
  | { ok: false; problem: string }
  | { ok: true; model: DataModel; plan: DefinitionPlan };

/** Every change sent to core (an operation, or a few as one), and whether it was a preview. */
interface Sent {
  operation: ModelChange;
  preview: boolean;
}

/** A change's operations, in order. */
const operationsIn = (change: ModelChange): readonly ModelOperation[] =>
  "op" in change ? [change] : change;

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(async () => {
      // A test on the page's clock moves it on, by nothing.
      if (vi.isFakeTimers()) {
        await vi.advanceTimersByTimeAsync(0);
        return;
      }
      const { promise, resolve } = Promise.withResolvers<boolean>();
      setTimeout(() => {
        resolve(true);
      }, 0);
      await promise;
    });
  }
};

/**
 * The Data view on a draft whose model is `model`, core answering each
 * operation with `answer`; with `running`, the chat's agent at work.
 */
const shown = async (
  model: DataModel,
  answer: Answer,
  {
    running = false,
    uses = [],
    unavailable,
  }: { running?: boolean; uses?: IndexUse[]; unavailable?: string } = {}
) => {
  const sent: Sent[] = [];
  let held = model;
  // The preview's test data: one note, until it is reset.
  let notes = [
    {
      id: "note-1",
      owner: "user-1",
      revision: 1,
      createdAt: "2026-11-09T09:00:00.000Z",
      updatedAt: "2026-11-09T09:00:00.000Z",
      fields: { title: "Call the bank" },
    },
  ];
  const testData = {
    tables: async () => {
      await Promise.resolve();
      return [
        {
          name: "notes",
          read: "appMembers" as const,
          write: "appMembers" as const,
          sensitive: false,
          fields: [{ name: "title", kind: "string", required: true }],
          records: notes.length,
        },
      ];
    },
    // A second page past the notes, which nothing here scrolls to.
    records: async (_app: string, _table: string, cursor: string | null) => {
      await Promise.resolve();
      recordReads.push(cursor);
      if (failFirstPage && cursor === null) {
        failFirstPage = false;
        throw new Error("The records couldn't be read.");
      }
      return { records: notes, cursor: cursor === null ? "page-2" : null };
    },
    resetData: async () => {
      await Promise.resolve();
      if (refuseReset) {
        throw new Error("A build is still writing the test data.");
      }
      notes = [];
      emptied = null;
    },
    testDataEmptied: async () => {
      await Promise.resolve();
      return emptied;
    },
  };
  // Asked for test data, the App's agent adds a note in its turn.
  const fill = async (): Promise<boolean> => {
    await Promise.resolve();
    fills += 1;
    notes = [
      ...notes,
      {
        id: "note-2",
        owner: "user-1",
        revision: 1,
        createdAt: "2026-11-09T10:00:00.000Z",
        updatedAt: "2026-11-09T10:00:00.000Z",
        fields: { title: "Pay the rent" },
      },
    ];
    return true;
  };
  // The draft's revision, which each change moves on. The page is shown
  // at revision 1 and reads the draft again only as `moveDraft` says, as a
  // page whose read after a change hasn't landed yet: its next change still
  // goes over the revision the last one left, or core refuses it.
  let revisionNow = 1;
  const definitions = {
    dataModel: async () => {
      await Promise.resolve();
      if (failModel) {
        throw new Error("The model couldn't be read.");
      }
      return { model: held, plan: nothingPlanned, uses };
    },
    define: async (
      _app: string,
      revision: number,
      operation: ModelChange,
      preview = false
    ): Promise<DataModelChange> => {
      await Promise.resolve();
      if (revision !== revisionNow) {
        throw Object.assign(
          new Error(
            "Someone else changed this at the same time. Check the changes, then try again."
          ),
          { code: "draft.conflict" }
        );
      }
      sent.push({ operation, preview });
      // A few operations as one: each after the one before, all or none.
      let after: DataModel = held;
      let plan = nothingPlanned;
      for (const each of operationsIn(operation)) {
        const answered = answer(each, after);
        if (!answered.ok) {
          return answered;
        }
        ({ model: after, plan } = answered);
      }
      if (!preview) {
        held = after;
        revisionNow += 1;
      }
      return {
        ok: true,
        model: after,
        plan,
        change: plan,
        revision: revisionNow,
      };
    },
  };
  const apps = { ...definitions, preview: testData };
  const core = {
    withSession: async <T,>(
      action: (session: { apps: typeof apps }) => Promise<T>
    ): Promise<T> => await action({ apps }),
  };
  const Shown = () => {
    const [working, setWorking] = useState(running);
    const [draftRevision, setDraftRevision] = useState(1);
    useEffect(() => {
      agentTurn = setWorking;
      moveDraft = (moved) => {
        held = moved ?? held;
        revisionNow += 1;
        setDraftRevision(revisionNow);
      };
    }, []);
    return (
      <AppDataModel
        app="app-1"
        fillUnavailable={unavailable}
        onFillTestData={fill}
        revision={draftRevision}
        running={working}
      />
    );
  };
  const rootRoute = createRootRoute({ component: Shown });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  return sent;
};

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The last button that reads `name`, or is named so. */
const button = (name: string) =>
  [...document.querySelectorAll("button")].findLast(
    (each) =>
      each.textContent.trim() === name ||
      each.getAttribute("aria-label") === name
  );

/** The asking dialog's confirming action: its last, after Cancel. */
const confirmation = () =>
  [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].at(
    -1
  );

/** The last control named `label`. */
const labelled = (label: string) =>
  [...document.querySelectorAll(`[aria-label="${label}"]`)].at(-1);

/** A Field label's required mark, at the end of its text. */
const REQUIRED_MARK = /\*$/u;

/** The control the label `label` is for: the last one, or the `first`. */
const labelledBy = (label: string, which: "first" | "last" = "last") => {
  const labels = [...document.querySelectorAll("label")];
  // A Field's label carries its required mark in its text, shown only when
  // the control is required: the name is what stands before it.
  const matches = (each: HTMLLabelElement) =>
    each.textContent.trim().replace(REQUIRED_MARK, "") === label;
  const named =
    which === "first" ? labels.find(matches) : labels.findLast(matches);
  if (named === undefined) {
    return null;
  }
  // By the label's `for`, or by the control that names itself by the label
  // (a Field's label and its Switch).
  const byFor =
    named.htmlFor === ""
      ? null
      : document.querySelector(`[id="${named.htmlFor}"]`);
  const byName =
    named.id === ""
      ? null
      : document.querySelector(`[aria-labelledby~="${named.id}"]`);
  return byFor ?? byName;
};

/** Types `value` into the input named `label`. */
const type = async (label: string, value: string): Promise<void> => {
  const box = labelled(label) ?? labelledBy(label);
  if (!(box instanceof HTMLInputElement)) {
    throw new TypeError(`No input ${label}`);
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** What the input named `label` holds. */
const typedIn = (label: string): string | null => {
  const box = labelled(label);
  return box instanceof HTMLInputElement ? box.value : null;
};

/** Picks `option` from the select named `label`. */
const choose = async (label: string, option: string): Promise<void> => {
  await press(labelled(label));
  await press(
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent.trim().startsWith(option)
    )
  );
};

/** The fields the table's Fields view lists, each its button, by name. */
const fieldButtons = (): [string, HTMLElement][] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Fields"] [data-row-press]'
    ),
  ].map((each) => [each.textContent.trim(), each]);

/** The fields the table's Fields view lists, by name. */
const fieldsShown = (): string[] => fieldButtons().map(([name]) => name);

/** Opens the field `name` from the Fields view's list. */
const openField = async (name: string): Promise<void> => {
  await press(fieldButtons().find(([listed]) => listed === name)?.[1]);
};

/** Adds the option `value` to the choice open. */
const addOption = async (value: string): Promise<void> => {
  await type("New option", value);
  await press(button("Add option"));
};

/** Opens the table's Fields view, from its bar. */
const showFields = async (): Promise<void> => {
  await press(button("Fields"));
};

/** Adds a field in the Fields view: its name, kind, and what more it takes. */
const addField = async (
  name: string,
  kind: string,
  more?: () => Promise<void>
): Promise<void> => {
  // Starts a new field from its kind, picked from all of them laid out.
  await press(button("Add field"));
  await press(
    [
      ...document.querySelectorAll(
        '[aria-label="Kinds of field"] [data-row-press]'
      ),
    ].find((each) => each.textContent.startsWith(kind))
  );
  await type("Field name", name);
  await more?.();
  await press(button("Add field"));
};

/** `model` with `field` added to its first table. */
const withField = (model: DataModel, field: DataModelField): DataModel => ({
  ...model,
  tables: model.tables.map((table, index) =>
    index === 0 ? { ...table, fields: [...table.fields, field] } : table
  ),
});

/** Whether a plan on screen keeps the values of `field`. */
const keeps = (field: string): boolean =>
  document.body.textContent.includes(
    `Keeps the values of ${field} in notes, though nothing reads them any more.`
  );

/** Whether a review says the App changed since it opened. */
const movedOn = (): boolean =>
  document.body.textContent.includes(
    "The App changed in the meantime. Check again what this does."
  );

describe("an App's data model, changed in its workspace", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    fills = 0;
    recordReads = [];
    emptied = null;
    failModel = false;
    i18n.loadAndActivate({ locale: "en", messages: {} });
    refuseReset = false;
    localStorage.clear();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("creates a table, and adds a field of each kind in line, each sent as the definition's own operation", async () => {
    const empty: DataModel = { tables: [], bindings: [] };
    const sent = await shown(empty, (operation, model) => {
      if (operation.op === "addTable") {
        return {
          ok: true,
          model: {
            ...model,
            tables: [
              {
                ...notesTable(),
                id: "t",
                name: operation.name,
                fields: [],
              },
            ],
          },
          plan: { ...nothingPlanned, addedTables: [operation.name] },
        };
      }
      if (operation.op === "addField") {
        return {
          ok: true,
          model: withField(model, text(operation.name)),
          plan: nothingPlanned,
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });
    const emptyShown = document.body.textContent.includes("No tables yet");

    await press(button("New table"));
    await type("Name", "Open tasks");
    const savedAs = document.body.textContent.includes("Saved as openTasks");
    await choose("Who can see and change its records", "Only the person");
    await press(button("Create table"));
    const title = document.querySelector("nav [aria-current]")?.textContent;

    const kinds: [string, string, (() => Promise<void>)?][] = [
      ["title", "Text"],
      ["estimate", "Number"],
      ["done", "Yes or no"],
      ["due", "Date"],
      [
        "status",
        "Choice",
        async () => {
          await addOption("open");
          await addOption("done");
          await addOption("open");
        },
      ],
      [
        "parent",
        "Link to a table",
        async () => {
          await choose("Links to", "openTasks");
        },
      ],
      ["owner", "Person"],
      ["contact", "Email"],
      ["attachment", "File"],
      [
        "budget",
        "Money",
        async () => {
          await press(labelledBy("Required"));
        },
      ],
    ];
    await showFields();
    for (const [name, kind, more] of kinds) {
      // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person adds them
      await addField(name, kind, more);
    }

    expect({
      emptyShown,
      savedAs,
      title,
      // The field just added is the one open, marked so in the list.
      open: document.querySelector('[aria-label="Fields"] [aria-current]')
        ?.textContent,
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
      previewedFirst: sent.filter(({ preview }) => preview).length,
      fields: fieldsShown(),
    }).toStrictEqual({
      emptyShown: true,
      savedAs: true,
      title: "openTasks",
      open: "budget",
      made: [
        {
          op: "addTable",
          name: "openTasks",
          access: { read: "owner", write: "owner" },
        },
        {
          op: "addField",
          table: "openTasks",
          name: "title",
          type: "v.string().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "estimate",
          type: "v.number().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "done",
          type: "v.boolean().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "due",
          type: "v.timestamp().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "status",
          type: 'v.enum(["open", "done"]).optional()',
        },
        {
          op: "addField",
          table: "openTasks",
          name: "parent",
          type: 'v.id("openTasks").optional()',
        },
        {
          op: "addField",
          table: "openTasks",
          name: "owner",
          type: "v.person().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "contact",
          type: "v.string().email().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "attachment",
          type: "v.file().optional()",
        },
        {
          op: "addField",
          table: "openTasks",
          name: "budget",
          type: "v.money()",
        },
      ],
      previewedFirst: 11,
      fields: [
        "title",
        "estimate",
        "done",
        "due",
        "status",
        "parent",
        "owner",
        "contact",
        "attachment",
        "budget",
      ],
    });
  });

  it("renames a field, and retypes one only once the plan is shown and its records' value given", async () => {
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "renameField") {
        return {
          ok: true,
          model: {
            ...model,
            tables: model.tables.map((table) => ({
              ...table,
              fields: table.fields.map((field) =>
                field.name === operation.field
                  ? { ...field, name: operation.name }
                  : field
              ),
            })),
          },
          plan: nothingPlanned,
        };
      }
      if (operation.op === "changeField") {
        const status: DataModelField = {
          id: "id-status",
          name: "status",
          type: { kind: "choice", values: ["open", "done"] },
          required: true,
          code: 'v.enum(["open", "done"])',
          nullable: false,
          defaultCode: null,
        };
        return {
          ok: true,
          model: {
            ...model,
            tables: model.tables.map((table) => ({
              ...table,
              fields: table.fields.map((field) =>
                field.name === "status" ? status : field
              ),
            })),
          },
          plan: {
            ...nothingPlanned,
            checks: [
              {
                table: "notes",
                field: "status",
                date: false,
                answer:
                  "answer" in operation ? (operation.answer ?? null) : null,
                answered:
                  "answer" in operation && operation.answer !== undefined,
                absent: true,
                nulls: false,
              },
            ],
          },
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    // Each opened from the list, beside it.
    await showFields();
    await openField("title");
    await type("Field name", "heading");
    await press(button("Save"));
    const renamed = fieldsShown();

    await openField("status");
    await choose("Type", "Choice");
    await addOption("open");
    await addOption("done");
    await press(labelledBy("Required"));
    await press(button("Save"));
    const asked = document.body.textContent.includes(
      "notes already holds records. What should the ones without status get?"
    );
    const blocked = button("Make the change")?.hasAttribute("disabled");
    await choose("Value for status", "open");
    await press(button("Make the change"));
    await press(button("1 change to publish"));
    const planned = document.body.textContent.includes(
      "Records in notes that lack status get “open”."
    );

    expect({
      renamed,
      asked,
      blocked,
      planned,
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
    }).toStrictEqual({
      renamed: ["heading", "status"],
      asked: true,
      blocked: true,
      planned: true,
      made: [
        { op: "renameField", table: "notes", field: "title", name: "heading" },
        {
          op: "changeField",
          table: "notes",
          field: "status",
          type: 'v.enum(["open", "done"])',
          answer: "open",
        },
      ],
    });
  });

  it("removes a field once it says the values are kept, and says core's problem for a change it can't take", async () => {
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "removeField") {
        return {
          ok: true,
          model: {
            ...model,
            tables: model.tables.map((table) => ({
              ...table,
              fields: table.fields.filter(
                ({ name }) => name !== operation.field
              ),
            })),
          },
          plan: {
            ...nothingPlanned,
            keptFields: [{ table: "notes", field: operation.field }],
          },
        };
      }
      return {
        ok: false,
        problem:
          "`notes` has a field `title` already: change it with changeField.",
      };
    });

    await showFields();
    await openField("status");
    await press(button("Remove"));
    const said = document.body.textContent.includes(
      "Keeps the values of status in notes, though nothing reads them any more."
    );
    await press(button("Remove"));
    const removed = fieldsShown();
    await addField("title", "Text");

    expect({
      said,
      removed,
      problem: document.querySelector('[role="alert"]')?.textContent,
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map(({ op }) => op),
    }).toStrictEqual({
      said: true,
      removed: ["title"],
      problem:
        "`notes` has a field `title` already: change it with changeField.",
      made: ["removeField"],
    });
  });

  it("says what each kind takes in its own editor, and sends it as code declares it", async () => {
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "addField") {
        return {
          ok: true,
          model: withField(model, text(operation.name)),
          plan: nothingPlanned,
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    await showFields();
    await addField("estimate", "Number", async () => {
      await press(labelledBy("Allow decimals"));
      await type("Lowest", "0");
      await type("Highest", "100");
    });
    await addField("done", "Yes or no", async () => {
      await press(labelledBy("No"));
    });
    await addField("parent", "Link to a table", async () => {
      await press(labelledBy("Delete this record too"));
    });
    await addField("title2", "Text", async () => {
      await press(labelledBy("Remove spaces at the start and end"));
      await type("Most characters", "200");
    });
    await addField("crossed", "Number", async () => {
      await type("Lowest", "5");
      await type("Highest", "1");
    });
    const crossedRefused = button("Add field")?.hasAttribute("disabled");

    expect({
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "addField" ? operation.type : operation.op
        ),
      crossedRefused,
    }).toStrictEqual({
      made: [
        "v.number().integer().min(0).max(100).optional()",
        "v.boolean().default(false)",
        'v.id("notes", { onDelete: "cascade" }).optional()',
        "v.string().trim().max(200).optional()",
      ],
      crossedRefused: true,
    });
  });

  it("puts a choice's options, and the table's fields, in the order the person moves them a place at a time, saying where each now is", async () => {
    // The page's clock, which its announcer holds each message on.
    vi.useFakeTimers({ toFake: ["setTimeout", "requestAnimationFrame"] });
    const heard: string[] = [];
    const listening = new MutationObserver(() => {
      const words =
        document.querySelector('[data-ui-sdk-announcer=""]')?.textContent ?? "";
      if (words.includes("is now at place")) {
        heard.push(words);
      }
    });
    listening.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "addField") {
        return {
          ok: true,
          model: withField(model, text(operation.name)),
          plan: nothingPlanned,
        };
      }
      if (operation.op === "moveField") {
        const [table] = model.tables;
        const fields = table?.fields ?? [];
        const field = fields.find(({ name }) => name === operation.field);
        const rest = fields.filter(({ name }) => name !== operation.field);
        return {
          ok: true,
          model: {
            ...model,
            tables: table
              ? [
                  {
                    ...table,
                    fields: field
                      ? rest.toSpliced(operation.to, 0, field)
                      : fields,
                  },
                ]
              : [],
          },
          plan: nothingPlanned,
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    await showFields();
    await addField("stage", "Choice", async () => {
      await addOption("Open");
      await addOption("Done");
      await press(button("Move Done up"));
    });
    await press(button("Move status up"));
    // Each said whole, one after the other.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    listening.disconnect();

    expect({
      heard,
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "addField" ? operation.type : operation
        ),
      fields: fieldsShown(),
    }).toStrictEqual({
      heard: ["Done is now at place 1.", "status is now at place 1."],
      made: [
        'v.enum(["Done", "Open"]).optional()',
        { op: "moveField", table: "notes", field: "status", to: 0 },
      ],
      fields: ["status", "title", "stage"],
    });
  });

  it("makes a rename and a retype as one change, and keeps a form as typed when its review is cancelled", async () => {
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "renameField") {
        return {
          ok: true,
          model: {
            ...model,
            tables: model.tables.map((table) => ({
              ...table,
              fields: table.fields.map((field) =>
                field.name === operation.field
                  ? { ...field, name: operation.name }
                  : field
              ),
            })),
          },
          plan: nothingPlanned,
        };
      }
      if (operation.op === "changeField") {
        return { ok: true, model, plan: nothingPlanned };
      }
      if (operation.op === "addField") {
        // notes holds records: a required field asks what they get.
        return {
          ok: true,
          model: withField(model, text(operation.name, true)),
          plan: {
            ...nothingPlanned,
            checks: [
              {
                table: "notes",
                field: operation.name,
                date: false,
                answer: null,
                answered: false,
                absent: true,
                nulls: false,
              },
            ],
          },
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    await showFields();
    await openField("status");
    await type("Field name", "state");
    await press(labelledBy("Required"));
    await press(button("Save"));
    await press(button("Make the change"));
    const renamed = fieldsShown();

    await addField("priority", "Text", async () => {
      await press(labelledBy("Required"));
    });
    const asked = document.body.textContent.includes(
      "What should the ones without priority get?"
    );
    await press(button("Cancel"));
    const kept = labelled("Field name");

    expect({
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
      renamed,
      asked,
      kept: kept instanceof HTMLInputElement ? kept.value : undefined,
    }).toStrictEqual({
      made: [
        [
          { op: "renameField", table: "notes", field: "status", name: "state" },
          {
            op: "changeField",
            table: "notes",
            field: "state",
            type: "v.string()",
          },
        ],
      ],
      renamed: ["title", "state"],
      asked: true,
      kept: "priority",
    });
  });

  it("answers who can see a table's records, says what that means, and saves exactly that access", async () => {
    const owner: DataModelField = {
      id: "id-owner",
      name: "owner",
      type: { kind: "person" },
      required: false,
      code: "v.person()",
      nullable: false,
      defaultCode: null,
    };
    const sent = await shown(
      withField(notesModel(), owner),
      (operation, model) => {
        if (operation.op === "setAccess") {
          return { ok: true, model, plan: nothingPlanned };
        }
        throw new Error(`Not asked for: ${operation.op}`);
      }
    );

    await press(button("Access"));
    // Who can see them, the first question; who can change them follows.
    await press(labelledBy("The person in owner", "first"));
    const said = document.body.textContent.includes(
      "Sam sees only the records in notes whose owner is Sam."
    );
    await press(button("Save access"));
    await press(button("Make the change"));

    expect({
      said,
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
    }).toStrictEqual({
      said: true,
      made: [
        {
          op: "setAccess",
          table: "notes",
          access: {
            read: "appMembers",
            write: "appMembers",
            // Who changes narrows with who sees.
            rows: {
              read: [{ kind: "person", field: "owner" }],
              write: [{ kind: "person", field: "owner" }],
            },
          },
        },
      ],
    });
  });

  it("records every look at a table's records once it's switched on, and keeps it on", async () => {
    const sent = await shown(notesModel(), (operation, model) => {
      if (operation.op === "setAccess") {
        return {
          ok: true,
          model: {
            ...model,
            tables: model.tables.map((table) => ({
              ...table,
              sensitive: operation.sensitive === true,
            })),
          },
          plan: nothingPlanned,
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    await press(button("Access"));
    await press(labelled("Sensitive records"));
    await press(button("Save access"));
    await press(button("Make the change"));
    const toggle = labelled("Sensitive records");

    expect({
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
      locked:
        toggle instanceof HTMLElement && toggle.dataset.disabled !== undefined,
    }).toStrictEqual({
      made: [
        {
          op: "setAccess",
          table: "notes",
          access: { read: "appMembers", write: "appMembers" },
          sensitive: true,
        },
      ],
      locked: true,
    });
  });

  it("shows what uses each index and what a query lacks, and adds one named from its field", async () => {
    const model = notesModel();
    const indexed: DataModel = {
      ...model,
      tables: model.tables.map((table) => ({
        ...table,
        indexes: [{ name: "by_status", fields: ["status"] }],
      })),
    };
    const sent = await shown(
      indexed,
      (operation, held) => {
        if (operation.op === "addIndex") {
          return { ok: true, model: held, plan: nothingPlanned };
        }
        throw new Error(`Not asked for: ${operation.op}`);
      },
      {
        uses: [
          {
            table: "notes",
            index: "by_status",
            query: "notes.byStatus",
            pages: ["/board"],
          },
          {
            table: "notes",
            index: "by_title",
            query: "notes.byTitle",
            pages: [],
          },
        ],
      }
    );

    await press(button("Indexes"));
    const shownText = document.body.textContent;
    // Added from the card's header, in a dialog that closes once it's made.
    await press(button("Add index"));
    const asked = document.querySelector('[role="dialog"]') !== null;
    await choose("Field", "title");
    await press(button("Add index"));

    expect({
      usedBy: shownText.includes("Used by notes.byStatus (on /board)"),
      missing: shownText.includes(
        "notes.byTitle reads the index by_title, which this table doesn’t have."
      ),
      asked,
      closed: document.querySelector('[role="dialog"]') === null,
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
    }).toStrictEqual({
      usedBy: true,
      missing: true,
      asked: true,
      closed: true,
      made: [
        { op: "addIndex", table: "notes", name: "by_title", fields: ["title"] },
      ],
    });
  });

  it("keeps a field's default and null as its options change, and asks no value for an optional field", async () => {
    const model = notesModel();
    const score: DataModelField = {
      id: "id-score",
      name: "score",
      type: { kind: "number", integer: false, min: null, max: null },
      required: true,
      code: "v.number().nullable()",
      nullable: true,
      defaultCode: ".default(0)",
    };
    const sent = await shown(withField(model, score), (operation, held) => {
      if (operation.op === "changeField") {
        return {
          ok: true,
          model: held,
          // The notes it checks have no answer: an optional field needs none.
          plan: {
            ...nothingPlanned,
            checks:
              operation.field === "status"
                ? [
                    {
                      table: "notes",
                      field: "status",
                      date: false,
                      answer: null,
                      answered: false,
                      absent: true,
                      nulls: false,
                    },
                  ]
                : [],
          },
        };
      }
      throw new Error(`Not asked for: ${operation.op}`);
    });

    await showFields();
    await openField("score");
    await type("Highest", "10");
    await press(button("Save"));
    await press(button("Make the change"));
    await openField("status");
    await type("Most characters", "100");
    await press(button("Save"));
    const blocked = button("Make the change")?.hasAttribute("disabled");
    await press(button("Make the change"));

    expect({
      blocked,
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "changeField" ? operation.type : operation.op
        ),
    }).toStrictEqual({
      blocked: false,
      made: [
        "v.number().max(10).nullable().default(0)",
        "v.string().max(100).optional()",
      ],
    });
  });

  it("keeps a bound smaller than its box can show while only the other one changes", async () => {
    const model = notesModel();
    const sent = await shown(
      withField(model, {
        id: "id-score",
        name: "score",
        type: { kind: "number", integer: false, min: 1e-101, max: null },
        required: true,
        code: "v.number().min(1e-101)",
        nullable: false,
        defaultCode: null,
      }),
      () => ({ ok: true, model, plan: nothingPlanned })
    );

    await showFields();
    await openField("score");
    await type("Highest", "10");
    await press(button("Save"));

    expect(
      sent
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "changeField" ? operation.type : operation.op
        )
    ).toStrictEqual(["v.number().min(1e-101).max(10)"]);
  });

  it("asks nothing more of a field its records' answer is null for, and says which records hold null", async () => {
    const model = notesModel();
    const score: DataModelField = {
      id: "id-score",
      name: "score",
      type: { kind: "number", integer: false, min: null, max: null },
      required: true,
      code: "v.number()",
      nullable: false,
      defaultCode: null,
    };
    const sent = await shown(withField(model, score), (operation, held) => {
      if (operation.op !== "changeField") {
        throw new Error(`Not asked for: ${operation.op}`);
      }
      // The notes lacking status take null, which it takes: answered.
      // Those holding null in score, which no longer takes it, need one.
      const check =
        operation.field === "status"
          ? { answer: null, answered: true, absent: true, nulls: false }
          : {
              answer: operation.answer ?? null,
              answered: operation.answer !== undefined,
              absent: false,
              nulls: true,
            };
      return {
        ok: true,
        model: held,
        plan: {
          ...nothingPlanned,
          checks: [
            { table: "notes", field: operation.field, date: false, ...check },
          ],
        },
      };
    });

    await showFields();
    await openField("status");
    await type("Most characters", "100");
    await press(button("Save"));
    const answered = {
      asked: document.body.textContent.includes(
        "What should the ones without status get?"
      ),
      said: document.body.textContent.includes(
        "Records in notes that lack status get “null”."
      ),
      blocked: button("Make the change")?.hasAttribute("disabled"),
    };
    await press(button("Make the change"));
    await openField("score");
    await type("Highest", "10");
    await press(button("Save"));
    await type("Value for score", "5");
    await press(button("Make the change"));
    await press(button("1 change to publish"));

    expect({
      answered,
      heldNull: document.body.textContent.includes(
        "Records in notes that hold null in score get “5”."
      ),
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "changeField" ? operation.answer : operation.op
        ),
    }).toStrictEqual({
      answered: { asked: false, said: true, blocked: false },
      heldNull: true,
      // Only score's records were asked a value.
      made: [undefined, 5],
    });
  });

  it("shows the test data's records, never the live App's, and resets it for everyone once the person confirms", async () => {
    const sent = await shown(notesModel(), () => {
      throw new Error("Nothing is defined");
    });
    const before = document.body.textContent.includes("Call the bank");

    await press(button("Reset test data"));
    const warned = document.body.textContent.includes(
      "Every test record goes, for everyone who builds this App."
    );
    await press(confirmation());

    expect({
      before,
      warned,
      sent,
      after: document.body.textContent.includes("Call the bank"),
    }).toStrictEqual({
      before: true,
      warned: true,
      // Nothing of the definition changed: only the test data, gone.
      sent: [],
      after: false,
    });
  });

  it("says why the test data wasn't reset, in the dialog that asked", async () => {
    refuseReset = true;
    await shown(notesModel(), () => {
      throw new Error("Nothing is defined");
    });

    await press(button("Reset test data"));
    await press(confirmation());

    expect({
      said: document
        .querySelector('[role="alertdialog"]')
        ?.textContent.includes("A build is still writing the test data."),
      kept: document.body.textContent.includes("Call the bank"),
    }).toStrictEqual({ said: true, kept: true });

    await press(button("Cancel"));
    await press(button("Reset test data"));

    expect(
      document.querySelector('[role="alertdialog"]')?.textContent
    ).not.toContain("A build is still writing the test data.");
  });

  it("asks the App's chat for test data from an empty table once, however often pressed, and shows what its agent added once its turn ends", async () => {
    const sent = await shown(notesModel(), () => {
      throw new Error("Nothing is defined");
    });
    const offered = button("Add test data") !== undefined;
    await press(button("Reset test data"));
    await press(confirmation());

    await press(button("Add test data"));
    // Pressed again before the agent's turn shows as running.
    await press(button("Add test data"));
    const asked = fills;
    const before = document.body.textContent.includes("Pay the rent");
    await act(async () => {
      agentTurn(true);
      await Promise.resolve();
    });
    await settled();
    const whileWorking = button("Add test data")?.hasAttribute("disabled");
    await act(async () => {
      agentTurn(false);
      await Promise.resolve();
    });
    await settled();

    expect({
      offered,
      asked,
      before,
      whileWorking,
      sent,
      after: document.body.textContent.includes("Pay the rent"),
    }).toStrictEqual({
      // Only under a table with no test records.
      offered: false,
      asked: 1,
      // Read again only once the agent's turn is over.
      before: false,
      whileWorking: true,
      sent: [],
      after: true,
    });
  });

  it("can't ask for test data without an AI provider, and says why", async () => {
    await shown(
      notesModel(),
      () => {
        throw new Error("Nothing is defined");
      },
      { unavailable: "Connect an AI provider to start asking" }
    );
    await press(button("Reset test data"));
    await press(confirmation());

    await press(button("Add test data"));

    expect({
      // Kept in reach, for its tooltip to say why.
      disabled: button("Add test data")?.getAttribute("aria-disabled"),
      asked: fills,
    }).toStrictEqual({ disabled: "true", asked: 0 });
  });

  it("keeps a half-typed field, and the table's records, as the chat's agent's turn ends", async () => {
    await shown(notesModel(), () => {
      throw new Error("Nothing is sent");
    });
    await showFields();
    await press(button("Add field"));
    await press(
      [
        ...document.querySelectorAll(
          '[aria-label="Kinds of field"] [data-row-press]'
        ),
      ].find((each) => each.textContent.startsWith("Text"))
    );
    await type("Field name", "priority");

    await act(async () => {
      agentTurn(true);
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      agentTurn(false);
      await Promise.resolve();
    });
    await settled();

    const box = labelled("Field name");
    expect(box instanceof HTMLInputElement ? box.value : null).toBe("priority");
  });

  it("keeps a half-typed field as the draft moves on, and says when its new version can't be read", async () => {
    const draft = notesModel();
    await shown(draft, () => {
      throw new Error("Nothing is sent");
    });
    await showFields();
    await press(button("Add field"));
    await press(
      [
        ...document.querySelectorAll(
          '[aria-label="Kinds of field"] [data-row-press]'
        ),
      ].find((each) => each.textContent.startsWith("Text"))
    );
    await type("Field name", "priority");

    // At once, while the new version is read, and once it is.
    act(() => {
      moveDraft(withField(draft, text("owner")));
    });
    const reading = typedIn("Field name");
    await settled();
    const read = { typed: typedIn("Field name"), fields: fieldsShown() };
    failModel = true;
    act(() => {
      moveDraft();
    });
    await settled();
    const warning = "Couldn't refresh. This may be out of date.";
    const failed = {
      typed: typedIn("Field name"),
      said: document.body.textContent.includes(warning),
    };
    failModel = false;
    await press(button("Try again"));

    expect({
      reading,
      read,
      failed,
      after: {
        typed: typedIn("Field name"),
        said: document.body.textContent.includes(warning),
      },
    }).toStrictEqual({
      reading: "priority",
      read: { typed: "priority", fields: ["title", "status", "owner"] },
      failed: { typed: "priority", said: true },
      after: { typed: "priority", said: false },
    });
  });

  it("shows what a reviewed change does now, before making it, once the draft moved on meanwhile", async () => {
    let kept = "status";
    const sent = await shown(notesModel(), (_operation, model) => ({
      ok: true,
      model,
      plan: {
        ...nothingPlanned,
        keptFields: [{ table: "notes", field: kept }],
      },
    }));
    const made = () => sent.filter(({ preview }) => !preview).length;
    await showFields();
    await openField("status");
    await press(button("Remove"));
    const first = { says: keeps("status"), moved: movedOn() };

    kept = "phase";
    act(() => {
      moveDraft();
    });
    await settled();
    await press(button("Remove"));
    const second = { says: keeps("phase"), moved: movedOn(), made: made() };
    await press(button("Remove"));

    expect({ first, second, made: made() }).toStrictEqual({
      first: { says: true, moved: false },
      second: { says: true, moved: true, made: 0 },
      made: 1,
    });
  });

  it("takes a bound as it is typed, a decimal or a negative, and none that isn't a number", async () => {
    const sent = await shown(notesModel(), (operation, model) => ({
      ok: true,
      model:
        operation.op === "addField"
          ? withField(model, text(operation.name))
          : model,
      plan: nothingPlanned,
    }));
    const steps: [string | null, boolean | undefined][] = [];
    const typed = async (label: string, value: string): Promise<void> => {
      await type(label, value);
      steps.push([
        typedIn(label),
        button("Add field")?.hasAttribute("disabled"),
      ]);
    };
    await showFields();
    await addField("offset", "Number", async () => {
      await typed("Lowest", "-");
      await typed("Lowest", "-5");
      await typed("Highest", "1.");
      await typed("Highest", "1.5");
    });
    await addField("code", "Text", async () => {
      await typed("Most characters", "-5");
      await typed("Most characters", "1.5");
      await typed("Most characters", "8");
    });

    expect({
      steps,
      made: sent
        .filter(({ preview }) => !preview)
        .flatMap(({ operation }) => operationsIn(operation))
        .map((operation) =>
          operation.op === "addField" ? operation.type : operation.op
        ),
    }).toStrictEqual({
      steps: [
        ["-", true],
        ["-5", false],
        ["1.", false],
        ["1.5", false],
        ["-5", true],
        ["1.5", true],
        ["8", false],
      ],
      made: [
        "v.number().min(-5).max(1.5).optional()",
        "v.string().max(8).optional()",
      ],
    });
  });

  it("shows and takes a bound as the page's language writes it", async () => {
    i18n.loadAndActivate({ locale: "nl", messages: {} });
    const model = notesModel();
    const sent = await shown(
      withField(model, {
        ...text("score"),
        type: { kind: "number", integer: false, min: 1.5, max: null },
        code: "v.number().min(1.5)",
      }),
      (_operation, after) => ({ ok: true, model: after, plan: nothingPlanned })
    );
    await showFields();
    await openField("score");
    const lowest = typedIn("Lowest");
    await type("Highest", "10.000");
    await press(button("Save"));
    await press(button("Make the change"));

    expect({
      lowest,
      made: sent
        .filter(({ preview }) => !preview)
        .map(({ operation }) => operation),
    }).toStrictEqual({
      lowest: "1,5",
      made: [
        {
          op: "changeField",
          table: "notes",
          field: "score",
          type: "v.number().min(1.5).max(10000).optional()",
        },
      ],
    });
  });

  it("says a date's answer as its day", async () => {
    await shown(notesModel(), () => {
      throw new Error("Nothing is sent");
    });
    expect(
      planLines(
        {
          ...nothingPlanned,
          checks: [
            {
              table: "notes",
              field: "due",
              date: true,
              answer: Date.UTC(2026, 9, 3),
              answered: true,
              absent: true,
              nulls: false,
            },
          ],
        },
        i18n
      ).map(({ text: said }) => said)
    ).toStrictEqual(["Records in notes that lack due get “Oct 3, 2026”."]);
  });

  it("reads the first page again on Try again when reading the records afresh after a turn failed", async () => {
    await shown(notesModel(), () => {
      throw new Error("Nothing is sent");
    });
    failFirstPage = true;
    await act(async () => {
      agentTurn(true);
      await Promise.resolve();
    });
    await act(async () => {
      agentTurn(false);
      await Promise.resolve();
    });
    await settled();
    const failed = button("Try again") !== undefined;

    await press(button("Try again"));

    expect({ failed, reads: recordReads }).toStrictEqual({
      failed: true,
      // The first read, the one after the turn that failed, and Try again.
      reads: [null, null, null],
    });
  });

  it("says plainly which tables' change emptied the test data, until it is closed", async () => {
    emptied = { id: "emptied-1", tables: ["notes", "tags"] };
    await shown(notesModel(), () => {
      throw new Error("Nothing is sent");
    });
    const said = document.body.textContent.includes(
      "The change to notes and tags couldn't keep the test data, so it is empty again. The live data isn't touched."
    );
    const titled = document.body.textContent.includes("Test data emptied");

    await press(document.querySelector("[data-slot=alert-close] button"));

    expect({
      said,
      titled,
      closed: !document.body.textContent.includes("Test data emptied"),
    }).toStrictEqual({ said: true, titled: true, closed: true });
  });

  it("changes nothing while the chat's agent works on the App", async () => {
    await shown(
      notesModel(),
      () => {
        throw new Error("Nothing is sent");
      },
      { running: true }
    );

    await showFields();

    expect({
      newTable: button("New table")?.hasAttribute("disabled"),
      addField: button("Add field")?.hasAttribute("disabled"),
      rename: labelled("Field name")?.hasAttribute("disabled"),
      move: labelled("Move title down")?.hasAttribute("disabled"),
    }).toStrictEqual({
      newTable: true,
      addField: true,
      rename: true,
      move: true,
    });
  });
});
