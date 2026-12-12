// @vitest-environment happy-dom
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  EndInspector,
  StepInspector,
  TriggerInspector,
} from "./step-inspector.tsx";
import type { EndFields } from "./step-inspector.tsx";
import { stepRecordAt, updateStep } from "./workflow-edit.ts";

// The panels of the canvas, every one built alike: a quiet head with the
// kind and its title; what defines it up front; the rest in rows, closed
// as it opens, each with what it holds at a glance. `+ Insert data` lists
// what a field may read where its step stands and writes the pick in the
// field's own form: an expression's words where the caret stood, or a
// name of its own in what an Ask AI step is given, written in its words.
// An Ask AI step's output fields are renamed, given a kind, added and
// removed, each saved as the step's compact descriptor.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every update already on its way land. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    await settled();
  });
};

const shown = async (page: ReactNode): Promise<void> => {
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(<I18nProvider i18n={i18n}>{page}</I18nProvider>);
    await settled();
  });
};

const workflow = JSON.stringify({
  $schema: "https://grasp.work/schemas/grasp-workflow/2.json",
  args: { kind: "object", fields: { customer: { kind: "string" } } },
  returns: {
    kind: "object",
    fields: { brief: { kind: "string" }, urgent: { kind: "boolean" } },
  },
  result: { $expr: "" },
  steps: [
    {
      id: "summarize",
      type: "generate",
      instructions: "Summarise the request",
      input: { customer: { $expr: "args.customer" } },
      returns: {
        kind: "object",
        fields: { brief: { kind: "string" }, urgent: { kind: "boolean" } },
      },
      timeout: "2 hours",
    },
    {
      id: "check",
      type: "if",
      condition: { $expr: " == true" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: [],
    },
    {
      id: "greet",
      type: "generate",
      instructions: "Say hello to",
      input: {},
      returns: { kind: "string" },
    },
  ],
});

/** Step `id` as core draws it, at its place in the list. */
const taskOf = (id: string, kind: string, index: number): DiagramTask => ({
  id,
  pointer: `/steps/${String(index)}`,
  kind,
  label: null,
  detail: null,
  guarded: false,
  app: null,
  scopes:
    kind === "if"
      ? (["then", "else"] as const).map((scope) => ({
          kind: scope,
          name: null,
          guarded: false,
          tasks: [],
        }))
      : [],
});

/** Who reads a field where no step does. */
const nobodyReads = (): readonly string[] => [];

/**
 * Step `task`'s panel over a draft kept as core keeps it: each save
 * changes the step and makes the draft's next revision.
 */
const Harness = ({
  task,
  saved,
  fieldReaders = nobodyReads,
}: {
  task: DiagramTask;
  saved: Record<string, unknown>[];
  /** Who reads each of the step's output fields by name. */
  fieldReaders?: (field: string) => readonly string[];
}) => {
  const [draft, setDraft] = useState({ source: workflow, revision: 1 });
  return (
    <StepInspector
      catalog={new Map()}
      edits={{
        save: async (fields) => {
          saved.push(fields);
          setDraft((before) => ({
            source: updateStep(before.source, task.pointer, fields),
            revision: before.revision + 1,
          }));
          return await Promise.resolve(true);
        },
        duplicate: () => {},
        remove: () => {},
        readers: [],
        locked: false,
        confirming: false,
        onConfirming: () => {},
        fieldReaders,
      }}
      onClose={() => {}}
      problems={[]}
      revision={draft.revision}
      source={draft.source}
      step={stepRecordAt(draft.source, task.pointer) ?? {}}
      task={task}
    />
  );
};

/** The panel's rows that open, each as its button reads and whether it is open. */
const rows = (): [string, string | null][] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
    ),
  ].map((each) => [each.textContent, each.getAttribute("aria-expanded")]);

/** Opens or closes the row named `name`. */
const toggleRow = async (name: string): Promise<void> => {
  await act$(() => {
    [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
      ),
    ]
      .find((each) => each.textContent.startsWith(name))
      ?.click();
  });
};

/** Presses the button named, or reading, `name`. */
const press = async (name: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find(
        (button) =>
          button.getAttribute("aria-label") === name ||
          button.textContent === name
      )
      ?.click();
  });
};

/** The options of the open Insert data list, by name. */
const options = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[role='option']")].map(
    (option) => option.textContent
  );

/** Picks the option of the open list that reads `words` first. */
const pick = async (words: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>("[role='option']")]
      .find((option) => option.textContent.startsWith(words))
      ?.click();
  });
};

/** Types `text` into `field`, as typing lands. */
const typeInto = async (
  field: HTMLInputElement | HTMLTextAreaElement | undefined,
  text: string
): Promise<void> => {
  await act$(() => {
    if (field === undefined) {
      return;
    }
    field.focus();
    const prototype =
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Leaves `field`, as focus moving on does. */
const leave = async (field: Element | undefined): Promise<void> => {
  await act$(() => {
    field?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
};

/** Picks `value` in the select named `name`. */
const choose = async (name: string, value: string): Promise<void> => {
  await act$(() => {
    const select = document.querySelector<HTMLSelectElement>(
      `select[aria-label='${name}']`
    );
    if (select === null) {
      return;
    }
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

/** The field controls labelled `name`, in order. */
const named = (name: string): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>(`input[aria-label='${name}']`),
];

/** The text field whose label reads `label`. */
const fieldOf = (label: string): HTMLTextAreaElement | undefined => {
  const id = [...document.querySelectorAll("label")]
    .find((each) => each.textContent === label)
    ?.getAttribute("for");
  const control =
    id === null || id === undefined ? null : document.querySelector(`#${id}`);
  return control instanceof HTMLTextAreaElement ? control : undefined;
};

describe("a panel of the canvas", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("opens calm: its kind and title, what defines the step up front, the rest in rows closed with what each holds at a glance", async () => {
    await shown(
      <Harness saved={[]} task={taskOf("summarize", "generate", 0)} />
    );
    const panel = document.querySelector("[aria-label='Step']");

    expect({
      title: panel?.querySelector("h2")?.textContent.startsWith("Summarize"),
      kind: panel?.querySelector("h2")?.previousElementSibling
        ?.firstElementChild?.textContent,
      instructions: fieldOf("Instructions")?.value,
      rows: rows(),
      saving: panel?.textContent.includes("Discard"),
    }).toStrictEqual({
      title: true,
      kind: "Ask AI",
      instructions: "Summarise the request",
      rows: [
        ["Data and inputs1 field", "false"],
        ["Output fields2 fields", "false"],
        ["When it runsAlways · Gives up after 2 hours", "false"],
        ["Advancedsummarize", "false"],
      ],
      saving: false,
    });
  });

  it("lists what a field may read where its step stands, and writes the pick where the rule's caret stood, saved as its expression", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(<Harness saved={saved} task={taskOf("check", "if", 1)} />);
    const rule = fieldOf("Rule");
    await act$(() => {
      rule?.focus();
      rule?.setSelectionRange(0, 0);
    });
    await leave(rule);
    await press("Insert data into Rule");
    const listed = options();
    await pick("urgent");
    const typed = fieldOf("Rule")?.value;
    await press("Save");

    expect({ listed, typed, saved }).toStrictEqual({
      listed: [
        "customerargs.customer",
        "briefsummarize.brief",
        "urgentsummarize.urgent",
      ],
      typed: "summarize.urgent == true",
      saved: [{ condition: { $expr: "summarize.urgent == true" } }],
    });
  });

  it("keeps a pick for an Ask AI step's instructions in what it is given, under a name it writes in the words", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness saved={saved} task={taskOf("greet", "generate", 2)} />
    );
    await press("Insert data into Instructions");
    await pick("customer");
    await press("Save");

    expect(saved).toStrictEqual([
      {
        instructions: "Say hello to customer",
        input: { customer: { $expr: "args.customer" } },
      },
    ]);
  });

  it("keeps what is typed while someone else writes another field of the draft, and shows the draft's where they wrote that field", async () => {
    const task = taskOf("summarize", "generate", 0);
    const panel = (source: string, revision: number) => (
      <StepInspector
        catalog={new Map()}
        edits={{
          save: async () => await Promise.resolve(true),
          duplicate: () => {},
          remove: () => {},
          readers: [],
          locked: false,
          confirming: false,
          onConfirming: () => {},
          fieldReaders: () => [],
        }}
        onClose={() => {}}
        problems={[]}
        revision={revision}
        source={source}
        step={stepRecordAt(source, task.pointer) ?? {}}
        task={task}
      />
    );
    /** Draws the panel again over the draft as someone else left it, as the page does. */
    const redrawn = async (source: string, revision: number) => {
      await act$(() => {
        root?.render(
          <I18nProvider i18n={i18n}>{panel(source, revision)}</I18nProvider>
        );
      });
    };
    await shown(panel(workflow, 1));
    // Still typing, not saved yet.
    await typeInto(fieldOf("Instructions"), "Summarise it in a line");
    // Someone else (the chat's agent) writes the step's timeout.
    const timed = updateStep(workflow, task.pointer, { timeout: "1 hour" });
    await redrawn(timed, 2);
    const kept = fieldOf("Instructions")?.value;
    // Then its instructions.
    const written = updateStep(timed, task.pointer, {
      instructions: "List what they ask for",
    });
    await redrawn(written, 3);

    expect({ kept, after: fieldOf("Instructions")?.value }).toStrictEqual({
      kept: "Summarise it in a line",
      after: "List what they ask for",
    });
  });

  it("edits the fields an Ask AI step answers in, each change saved as its compact descriptor, and says why two of one name don't save", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness saved={saved} task={taskOf("summarize", "generate", 0)} />
    );
    await toggleRow("Output fields");
    await typeInto(named("Field name")[0], "summary");
    await leave(named("Field name")[0]);
    await choose("Kind of urgent", "array");
    await press("Add field");
    await press("Remove summary");
    await typeInto(named("Field name")[1], "urgent");
    await leave(named("Field name")[1]);
    const panel = document.querySelector("[aria-label='Step']")?.textContent;

    expect({
      saved: saved.map((fields) => fields.returns),
      said: panel?.includes(
        "Two fields are named urgent: give each a name of its own."
      ),
      open: rows()[1],
    }).toStrictEqual({
      saved: [
        {
          kind: "object",
          fields: { summary: { kind: "string" }, urgent: { kind: "boolean" } },
        },
        {
          kind: "object",
          fields: {
            summary: { kind: "string" },
            urgent: { kind: "array", item: { kind: "string" } },
          },
        },
        {
          kind: "object",
          fields: {
            summary: { kind: "string" },
            urgent: { kind: "array", item: { kind: "string" } },
            field: { kind: "string" },
          },
        },
        {
          kind: "object",
          fields: {
            urgent: { kind: "array", item: { kind: "string" } },
            field: { kind: "string" },
          },
        },
      ],
      said: true,
      open: ["Output fields2 fields", "true"],
    });
  });

  it("asks for a yes before it renames or removes an output field other steps read, as a delete does", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        fieldReaders={(field) => (field === "urgent" ? ["Check"] : [])}
        saved={saved}
        task={taskOf("summarize", "generate", 0)}
      />
    );
    await toggleRow("Output fields");
    // A field nobody reads renames at once.
    await typeInto(named("Field name")[0], "summary");
    await leave(named("Field name")[0]);
    await typeInto(named("Field name")[1], "important");
    await leave(named("Field name")[1]);
    const asked = document.querySelector("[role='alert']")?.textContent;
    const before = saved.length;
    await press("Save anyway");

    expect({
      asked,
      before,
      saved: saved.map((fields) => fields.returns),
    }).toStrictEqual({
      asked:
        "Other steps read urgentSaving leaves Check broken until it's changed.Save anywayKeep editing",
      before: 1,
      saved: [
        {
          kind: "object",
          fields: { summary: { kind: "string" }, urgent: { kind: "boolean" } },
        },
        {
          kind: "object",
          fields: {
            summary: { kind: "string" },
            important: { kind: "boolean" },
          },
        },
      ],
    });
  });

  it("shows what an Ask AI step gives back as it is, where it isn't named fields", async () => {
    await shown(<Harness saved={[]} task={taskOf("greet", "generate", 2)} />);
    await toggleRow("Output fields");

    expect({
      row: rows()[1],
      fields: named("Field name").length,
      shape: document
        .querySelector("[data-slot='panel-row'] ul")
        ?.textContent.includes("Text"),
    }).toStrictEqual({
      row: ["Output fieldsText", "true"],
      fields: 0,
      shape: true,
    });
  });

  it("builds what starts it and its End alike, the End's result taking a pick from the steps", async () => {
    const ended: EndFields[] = [];
    await shown(
      <>
        <TriggerInspector onClose={() => {}} source={workflow} trigger={null} />
        <EndInspector
          locked={false}
          onClose={() => {}}
          onSave={async (fields) => {
            ended.push(fields);
            return await Promise.resolve(true);
          }}
          problems={[]}
          revision={1}
          source={workflow}
        />
      </>
    );
    const panelRows = rows();
    await press("Insert data into Result");
    const listed = options();
    await pick("brief");
    await press("Save");

    expect({
      rows: panelRows,
      listed,
      ended,
    }).toStrictEqual({
      rows: [
        ["Data passed in1 field", "false"],
        ["Returned fields2 fields", "false"],
      ],
      listed: [
        "customerargs.customer",
        "briefsummarize.brief",
        "urgentsummarize.urgent",
        "Its whole resultgreet",
      ],
      ended: [{ result: { $expr: "summarize.brief" } }],
    });
  });
});
