// @vitest-environment happy-dom
import { isRecord } from "@grasp-os/shared/json";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { untilShown } from "../testing/test-dom.ts";
import type { Seen } from "./after-approval.ts";
import { branchOnAnswer, partNoReply } from "./answer-branch.ts";
import { KeepUnsaved } from "./autosave.tsx";
import { firstPathOf } from "./choice-paths.ts";
import { documentOf, stepRecordAt } from "./draft-document.ts";
import { withEarlyEnds } from "./early-ends.ts";
import { EndInspector } from "./end-inspector.tsx";
import type { EndFields } from "./ending-field.tsx";
import { loadExpressionParser } from "./expression-reads.ts";
import type { Soul } from "./souls.ts";
import { StepInspector } from "./step-inspector.tsx";
import { TriggerInspector } from "./trigger-inspector.tsx";
import { ActionsProvider } from "./workflow-actions.ts";
import type { ActionSource } from "./workflow-actions.ts";
import { updateStep, updateTop } from "./workflow-edit.ts";

// The panels of the canvas, every one built alike: a quiet head with the
// kind and its title; what defines it up front; the rest in one row, More
// options, closed as it opens. Each step is set by what a person picks and
// types: rules, data by name, people, an event, a list; and saved as the
// format has it, which core's own check (`checkWorkflow`) then passes. What
// Grasp wrote and no control says is shown for what it is, and stays as it
// was until someone changes it.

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
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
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

const never = (): boolean => false;
const nobody: readonly string[] = [];

/** Every text the draft of a harness has had. */
let drafts: string[] = [];

/** Who reads a field where no step does. */
const nobodyReads = (): readonly string[] => [];

/**
 * Step `task`'s panel over a draft kept as core keeps it: each save
 * changes the step and makes the draft's next revision.
 */
const Harness = ({
  task,
  open,
  saved,
  initial = workflow,
  fieldReaders = nobodyReads,
  workflow: id,
  refuses = never,
  until,
  readers = nobody,
  onBranch,
  onPartNoReply,
  onUnderYes,
  onSoul,
  soulRefused = false,
  onOpen,
  summaries,
  ends,
  external,
}: {
  workflow?: string;
  /** The draft as someone else writes it, once they do. */
  external?: string;
  /** What Edit fields saved of the workflow, where it may. */
  ends?: EndFields[];
  /** Whether core refuses this save. */
  refuses?: () => boolean;
  /** What a save waits for before it is there. */
  until?: () => Promise<void>;
  /** The steps that read this one's result. */
  readers?: readonly string[];
  onBranch?: (title: string, noReply?: string) => void;
  onPartNoReply?: (title: string) => void;
  onUnderYes?: (seen: Seen, title: string) => void;
  onSoul?: (soul: Soul) => void;
  /** Whether core found that its Soul takes no work now. */
  soulRefused?: boolean;
  /** Opens another panel, by what opens it. */
  onOpen?: (open: string) => void;
  /** What each step says of itself, by its ID. */
  summaries?: ReadonlyMap<string, string>;
  task: DiagramTask;
  /** What it is opened by, where that isn't the step's ID. */
  open?: string;
  saved: Record<string, unknown>[];
  initial?: string;
  /** Who reads each of the step's output fields by name. */
  fieldReaders?: (field: string) => readonly string[];
}) => {
  const [draft, setDraft] = useState(() => {
    drafts = [initial];
    return { source: initial, revision: 1 };
  });
  const [seen, setSeen] = useState(external);
  if (external !== seen) {
    setSeen(external);
    if (external !== undefined) {
      drafts.push(external);
      setDraft((was) => ({ source: external, revision: was.revision + 1 }));
    }
  }
  return (
    <StepInspector
      catalog={new Map()}
      open={open ?? task.id}
      edits={{
        save: async (fields) => {
          if (refuses()) {
            return await Promise.resolve(false);
          }
          await until?.();
          saved.push(fields);
          const source = updateStep(
            drafts.at(-1) ?? initial,
            task.pointer,
            fields
          );
          drafts.push(source);
          setDraft((before) => ({ source, revision: before.revision + 1 }));
          return await Promise.resolve(true);
        },
        duplicate: () => {},
        remove: () => {},
        branch: onBranch,
        partNoReply: onPartNoReply,
        underYes: onUnderYes,
        askSoul: onSoul,
        readers,
        locked: false,
        confirming: false,
        onConfirming: () => {},
        fieldReaders,
        saveEnd:
          ends === undefined
            ? undefined
            : async (fields, renames, step = {}) => {
                ends.push(fields);
                const last = drafts.at(-1) ?? initial;
                // The step's own fields first, in the same change.
                const own = Object.keys(step).length > 0;
                if (own) {
                  saved.push(step);
                }
                const before = own
                  ? updateStep(last, task.pointer, step)
                  : last;
                const source = withEarlyEnds(
                  updateTop(before, fields),
                  before,
                  undefined,
                  renames
                );
                drafts.push(source);
                setDraft((was) => ({ source, revision: was.revision + 1 }));
                return await Promise.resolve(true);
              },
      }}
      onClose={() => {}}
      onOpen={onOpen}
      problems={[]}
      revision={draft.revision}
      soulRefused={soulRefused}
      source={draft.source}
      step={stepRecordAt(draft.source, task.pointer) ?? {}}
      summaries={summaries}
      task={task}
      workflow={id}
    />
  );
};

/** What starts the workflow over a draft kept as core keeps it. */
const Start = ({ initial, saved }: { initial: unknown; saved: unknown[] }) => {
  const [args, setArgs] = useState(initial);
  return (
    <TriggerInspector
      onClose={() => {}}
      onSave={async (next) => {
        saved.push(next);
        setArgs(next);
        return await Promise.resolve(true);
      }}
      source={JSON.stringify({ args, steps: [] })}
      trigger={null}
    />
  );
};

/**
 * End's panel over a draft kept as core keeps it, held while a save is on
 * its way (`until`): each save changes it and makes its next revision.
 * `external` is the draft as someone else writes it, once they do.
 */
const End = ({
  initial,
  ended,
  until,
  external,
}: {
  initial: string;
  ended: EndFields[];
  until?: () => Promise<void>;
  external?: string;
}) => {
  const [draft, setDraft] = useState({ source: initial, revision: 1 });
  const [seen, setSeen] = useState(external);
  const [locked, setLocked] = useState(false);
  if (external !== seen) {
    setSeen(external);
    if (external !== undefined) {
      setDraft((was) => ({ source: external, revision: was.revision + 1 }));
    }
  }
  return (
    <EndInspector
      locked={locked}
      onClose={() => {}}
      onSave={async (fields, renames) => {
        setLocked(true);
        await until?.();
        setLocked(false);
        ended.push(fields);
        setDraft((was) => ({
          source: withEarlyEnds(
            updateTop(was.source, fields),
            was.source,
            undefined,
            renames
          ),
          revision: was.revision + 1,
        }));
        return true;
      }}
      problems={[]}
      revision={draft.revision}
      source={draft.source}
    />
  );
};

/** A draft of no steps that returns `returns`, End giving `result`. */
const endDraft = (returns: unknown, result: unknown): string =>
  JSON.stringify({ returns, result, steps: [] });

/** The kinds offered for the field `name`. */
const kindsOf = (name: string): string[] =>
  [
    ...document.querySelectorAll(`select[aria-label='Kind of ${name}'] option`),
  ].map((each) => each.textContent);

/** The number fields, in order. */
const numbers = (): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>("input[inputmode='decimal']"),
];

/** What a screen reader calls `control`: what labels it, before its own `aria-label`. */
const nameOf = (control: Element): string => {
  const ids = control.getAttribute("aria-labelledby")?.split(" ") ?? [];
  const labels = ids.flatMap(
    (id) => document.querySelector(`[id="${id}"]`)?.textContent ?? []
  );
  return labels.length === 0
    ? (control.getAttribute("aria-label") ?? "")
    : labels.join(" ");
};

/** Each group of parts by its name, and what each part in it is called. */
const partsNamed = (): Record<string, string[]> =>
  Object.fromEntries(
    [...document.querySelectorAll("fieldset")].map((group) => [
      nameOf(group),
      [...group.querySelectorAll("input, select, textarea")].map(nameOf),
    ])
  );

/** The panel's rows that open, each as its button reads and whether it is open. */
const rows = (): [string, string | null][] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
    ),
  ].map((each) => [each.textContent, each.getAttribute("aria-expanded")]);

/** Presses the button named, or reading, `name`: a menu's by the key that opens it. */
const press = async (name: string): Promise<void> => {
  await act$(() => {
    const found = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (button) =>
        button.getAttribute("aria-label") === name ||
        button.textContent === name
    );
    if (found?.getAttribute("aria-haspopup") === "menu") {
      found.focus();
      found.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    } else {
      found?.click();
    }
  });
};

/** What a menu or a list offers. */
const offeredRoles =
  "[role='option'], [role='menuitem'], [role='menuitemradio']";

/** Presses the last button that reads `name`. */
const pressLast = async (name: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .findLast(({ textContent }) => textContent === name)
      ?.click();
  });
};

/** The options of the open Insert data list, by name. */
const options = (): string[] =>
  [...document.querySelectorAll<HTMLElement>(offeredRoles)].map(
    (option) => option.textContent
  );

/** Picks the option of the open list that reads `words` first, or last after a face. */
const pick = async (words: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>(offeredRoles)]
      .find(
        ({ textContent }) =>
          textContent.startsWith(words) || textContent.endsWith(words)
      )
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

/** Makes `text` what the field that has focus holds, as a key pressed in it does; nothing where no field has. */
const typeInFocus = async (text: string): Promise<void> => {
  await act$(() => {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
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

/** The names of the fields Edit fields shows, as typed. */
const fieldNames = (): string[] =>
  named("Field name").map(({ value }) => value);

/** The text field whose label reads `label`. */
const fieldOf = (
  label: string
): HTMLTextAreaElement | HTMLInputElement | undefined => {
  const id = [...document.querySelectorAll("label")]
    .find((each) => each.textContent === label)
    ?.getAttribute("for");
  const control =
    id === null || id === undefined ? null : document.querySelector(`#${id}`);
  return control instanceof HTMLTextAreaElement ||
    control instanceof HTMLInputElement
    ? control
    : undefined;
};

/** The text control named `label`. */
const textbox = (
  label: string
): HTMLTextAreaElement | HTMLInputElement | undefined =>
  document.querySelector<HTMLTextAreaElement | HTMLInputElement>(
    `textarea[aria-label='${label}'], input[aria-label='${label}']`
  ) ?? undefined;

/** The button named `name`. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  document.querySelector<HTMLButtonElement>(`button[aria-label='${name}']`) ??
  undefined;

/** What the info mark about `label` says of it, as a screen reader hears it. */
const infoOf = (label: string): string | undefined => {
  const mark = buttonNamed(`More about ${label}`);
  const ids = mark?.getAttribute("aria-describedby")?.split(" ") ?? [];
  return mark === undefined
    ? undefined
    : ids
        .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
        .join(" ");
};

/** Whether `words` stand in the panel as a line of their own, not only behind an info mark. */
const saidInline = (words: string): boolean =>
  [
    ...document.querySelectorAll(
      "[aria-label='Step'] p, [aria-label='Step'] div"
    ),
  ]
    .filter((each) => each.closest("[role='tooltip']") === null)
    .some((each) => each.childElementCount === 0 && each.textContent === words);

/** The unit a time is in, as its select says it. */
const unit = (): string | undefined =>
  document.querySelector<HTMLSelectElement>("select[aria-label='Unit']")
    ?.selectedOptions[0]?.textContent;

/** Whether a button reads `name`. */
const hasButton = (name: string): boolean =>
  [...document.querySelectorAll("button")].some(
    (button) => button.textContent === name
  );

/** Who a decision asks, as its chips say them. */
const people = (): string[] =>
  [...document.querySelectorAll("ul[aria-label='Who decides'] li")].map(
    (each) => each.textContent
  );

/** The draft with `step` last, and what it needs declared. */
const withStep = (
  step: Record<string, unknown>,
  more: Record<string, unknown> = {}
): string => {
  const { result: _result, returns: _returns, ...draft } = documentOf(workflow);
  const steps: unknown[] = Array.isArray(draft.steps) ? draft.steps : [];
  return JSON.stringify({
    ...draft,
    bindings: {
      model: { contract: "grasp/model-step" },
      decisions: { approval: { contract: "grasp/approval" } },
      events: { replies: { contract: "grasp/email-reply" } },
      connectors: { mail: { contract: "mail.x@1" } },
    },
    ...more,
    steps: [
      ...steps.map((each) =>
        isRecord(each) && each.id === "check"
          ? { ...each, condition: { $expr: "true" } }
          : each
      ),
      step,
    ],
  });
};

/** An editor over `source` with step `task` open, which core refuses every save of. */
const refusing = (source: string, task?: DiagramTask) => (
  <I18nProvider i18n={i18n}>
    <KeepUnsaved source={source}>
      {task === undefined ? null : (
        <Harness key={task.id} refuses={() => true} saved={[]} task={task} />
      )}
    </KeepUnsaved>
  </I18nProvider>
);

/** Draws `next` in place of what is there. */
const draw = async (next: ReactNode) => {
  await act$(() => {
    root?.render(next);
  });
};

const approval = {
  id: "approve",
  type: "decide",
  decision: "approval",
  recipients: ["role:admin"],
  prompt: "Can it go ahead?",
  input: {},
};

/** A step that sends mail replied to at the run's own address. */
const mail = (id: string) => ({
  id,
  type: "call",
  connection: "mail",
  action: "mail.send",
  args: { replyTo: { $expr: "inbox.replies" } },
});

/** An object of these fields, as a descriptor says one. */
const objectOf = (own: Record<string, unknown>) => ({
  kind: "object",
  fields: own,
});

/** The panel of `step`, the draft's last, whose start gives a date. */
const panelOf = (step: Record<string, unknown>) => (
  <I18nProvider i18n={i18n}>
    <Harness
      initial={withStep(step, {
        args: objectOf({ due: { kind: "timestamp" } }),
      })}
      key={String(step.type)}
      saved={[]}
      task={taskOf("it", String(step.type), 3)}
    />
  </I18nProvider>
);

/** Each row: which of its boxes are marked wrong, and why. */
const marked = () =>
  [...document.querySelectorAll("li")].map((row) => [
    [...row.querySelectorAll("input[aria-invalid='true']")].map((input) =>
      input.getAttribute("aria-label")
    ),
    row.querySelector("[role='alert'], [data-slot='field-error']")?.textContent,
  ]);

/** The draft with a Brain search given `args`, last. */
const search = (args: unknown) =>
  withStep({
    id: "recall",
    type: "call",
    brain: "brain",
    action: "recall",
    args,
  });

/** What the panel of `step`, the draft's last, opens with: its kind, and its rows. */
const opensWith = async (step: Record<string, unknown>) => {
  await draw(
    <I18nProvider i18n={i18n}>
      <Harness
        initial={withStep(step)}
        key={String(step.id)}
        saved={[]}
        task={{
          ...taskOf(String(step.id), String(step.type), 3),
          label: typeof step.title === "string" ? step.title : null,
        }}
      />
    </I18nProvider>
  );
  return {
    kind: document.querySelector("h2")?.nextElementSibling?.textContent,
    rows: rows(),
  };
};

/** What core's own check says of the drafts these saves made, one after another: nothing where each passes. */
const checked = (saved: readonly Record<string, unknown>[]): unknown[] => {
  const source = drafts.at(-1);
  expect(drafts).toHaveLength(saved.length + 1);
  const outcome = checkWorkflow(documentOf(source ?? ""));
  // The fixture's own result, which another test sets, isn't its concern.
  return outcome.ok
    ? []
    : outcome.problems.filter(({ pointer }) => pointer.startsWith("/steps/"));
};

/** `page` where the tab's connection to core gives `session`. */
const onCore = (session: unknown, page: ReactNode): ReactNode => {
  const Page = (): ReactNode => page;
  const rootRoute = createRootRoute({ component: Page });
  const core = {
    withSession: async (action: (given: unknown) => Promise<unknown>) =>
      await action(session),
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: rootRoute,
    context: { core },
  });
  return <RouterProvider router={router} />;
};

/** A branch whose Yes holds `then`, and a loop that holds `inner`. */
const branchHolding = (then: unknown[]) => ({
  id: "check",
  type: "if",
  condition: { $expr: "true" },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then,
});
const loopHolding = (inner: unknown[]) => ({
  id: "each",
  type: "forEach",
  items: { $expr: "[1]" },
  do: inner,
});

/** What the approval at `pointer` among `steps` says a no changes, and whether it offers a branch. */
const approvalSays = async (
  steps: unknown[],
  pointer: string,
  readers: readonly string[] = nobody,
  result: unknown = 1
) => {
  await draw(
    <I18nProvider i18n={i18n}>
      <Harness
        initial={JSON.stringify({ ...documentOf(workflow), result, steps })}
        key={JSON.stringify([steps, readers])}
        onBranch={() => {}}
        onUnderYes={() => {}}
        readers={readers}
        saved={[]}
        task={{ ...taskOf("approve", "decide", 0), pointer }}
      />
    </I18nProvider>
  );
  return {
    warns: document.querySelector("[data-slot='alert']")?.textContent,
    branch: hasButton("Branch on the answer"),
  };
};

/** What a branch with an empty Yes says of the `after` steps that follow it. */
const branchSays = async (after: number) => {
  const steps = [
    {
      id: "check",
      type: "if",
      condition: { $expr: "args.customer == 'x'" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: [],
    },
    ...Array.from({ length: after }, (_each, index) => ({
      id: `log${String(index)}`,
      type: "wait",
      title: `Is it ${String(index)}?`,
      for: "1 minute",
    })),
  ];
  await draw(
    <I18nProvider i18n={i18n}>
      <Harness
        initial={JSON.stringify({
          ...documentOf(workflow),
          result: 1,
          steps,
        })}
        key={after}
        onUnderYes={() => {}}
        saved={[]}
        task={taskOf("check", "if", 0)}
      />
    </I18nProvider>
  );
  return document.querySelector("[data-slot='alert']")?.textContent;
};

/** Asks the panel's menu for the field `label` as its formula. */
const showFormula = async (label: string): Promise<void> => {
  await press("More actions");
  await pick(`Edit “${label}” as a formula`);
};

/** Opens More options, the panel's last row. */
const openMore = async (): Promise<void> => {
  await act$(() => {
    [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
      ),
    ]
      .at(-1)
      ?.click();
  });
};

/** What the End of a workflow that says it gives back `returns` says under its name. */
const endSays = async (returns?: unknown) => {
  await draw(
    <I18nProvider i18n={i18n}>
      <EndInspector
        key={JSON.stringify(returns)}
        locked={false}
        onClose={() => {}}
        onSave={async () => await Promise.resolve(true)}
        problems={[]}
        revision={1}
        source={JSON.stringify({ returns, result: {}, steps: [] })}
      />
    </I18nProvider>
  );
  return document.querySelector("h2")?.nextElementSibling?.textContent;
};

/** Whether a wait after a Stop, with a rule of its own where one is given, says it never runs. */
const saysNeverRuns = async (rule?: string) => {
  await draw(
    <I18nProvider i18n={i18n}>
      <Harness
        initial={JSON.stringify({
          args: objectOf({ late: { kind: "boolean" } }),
          steps: [
            {
              id: "halt",
              type: "raise",
              ...(rule === undefined ? {} : { if: { $expr: rule } }),
              error: { code: "run.halt", message: "Stopped." },
            },
            { id: "it", type: "wait", for: "1 day" },
          ],
        })}
        key={String(rule)}
        saved={[]}
        task={taskOf("it", "wait", 1)}
      />
    </I18nProvider>
  );
  return document.body.textContent.includes(
    "“Halt” comes before it and always ends the run."
  );
};

/** A draft that starts with an amount and gives it back, its first step `step`, then one that may read it. */
const withFirst = (step: Record<string, unknown>): string =>
  JSON.stringify({
    $schema: "https://joingrasp.app/schemas/workflow.v1.json",
    args: objectOf({ amount: { kind: "number" } }),
    returns: objectOf({ paid: { kind: "number" } }),
    result: { paid: { $expr: "args.amount" } },
    steps: [
      step,
      {
        id: "large",
        type: "if",
        condition: { $expr: "true" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [],
      },
    ],
  });

/** A rule of a choice between named paths, with nothing on its path yet. */
const pathStep = (id: string, name: string, no: unknown[]) => ({
  id,
  type: "if",
  case: name,
  condition: { $expr: "summarize.urgent" },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: no,
});

/** The draft with a choice between two named paths, titled as a whole. */
const choice = updateStep(workflow, "/steps/1", {
  ...pathStep("check", "Small", [pathStep("larger", "Large", [])]),
  title: "Choose a size",
});

/** Step `id`, the start of the named path `name`, as core draws it, with the paths after it in `no`. */
const pathTask = (
  id: string,
  name: string,
  pointer: string,
  no: DiagramTask[]
): DiagramTask => ({
  ...taskOf(id, "if", 0),
  pointer,
  scopes: [
    { kind: "then", name, guarded: false, tasks: [] },
    { kind: "else", name: null, guarded: false, tasks: no },
  ],
});

/** What the panel `open` opens of `choice` shows and offers, and what renaming its heading saves. */
const pathShows = async (task: DiagramTask, open: string) => {
  const saved: Record<string, unknown>[] = [];
  await draw(
    <I18nProvider i18n={i18n}>
      <Harness
        initial={choice}
        key={open}
        open={open}
        saved={saved}
        task={{ ...task, label: "Choose a size" }}
      />
    </I18nProvider>
  );
  const heading = document.querySelector("h2");
  const opened = {
    name: heading?.querySelector("button")?.textContent,
    kind: heading?.nextElementSibling?.textContent,
    fields: [...document.querySelectorAll("textarea")]
      .filter((each) => each.closest("[data-slot='panel-row']") === null)
      .map(nameOf),
    rule: ["Takes this path when", "If no earlier path matches"].filter(
      (label) => document.body.textContent.includes(label)
    ),
    order: document.body.textContent.includes(
      "Paths are checked from top to bottom."
    ),
    rows: rows().map(([words]) => words),
  };
  await press("More actions");
  const offers = options();
  await pick(offers[0] ?? "");
  await act$(() => heading?.querySelector("button")?.click());
  const name = textbox("Name of this path") ?? textbox("Title of this branch");
  await typeInto(name, "Tiny");
  await leave(name);
  return { ...opened, offers, saved };
};

/** Whether the open path says that no run takes it. */
const takesNone = () =>
  document.body.textContent.includes("No rule yet, so no run takes this path.");

/** A Soul who takes work, told from others by `n`. */
const soul = (n: number, name: string): Soul => ({
  teammateId: teammateIdSchema.parse(
    `tm_00000000-0000-4000-8000-00000000000${String(n)}`
  ),
  name,
  role: "Answer Writer",
  hue: "leaf",
  shape: "oval",
  variant: null,
});

/** The draft with a step that asks `ada` for a draft, last. */
const asking = (ada: Soul, args?: unknown) =>
  withStep(
    {
      id: "draft",
      type: "call",
      teammate: "ada",
      action: "draft",
      args: args ?? { task: { $expr: "args.customer" } },
    },
    { bindings: { teammates: { ada: { teammate: ada.teammateId } } } }
  );

/** What the panel says its step still needs. */
const needs = () =>
  /Still needed before it can run: [^.]*/u.exec(document.body.textContent)?.[0];

/** What the panel says is wrong. */
const panelErrors = () =>
  Array.from(
    document.querySelectorAll("[role='alert'], [data-slot='field-error']"),
    (each) => each.textContent
  );
describe("a panel of the canvas", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("opens calm: its title and kind, the one field it is decided by, the rest a row each, closed with what is set there", async () => {
    await shown(
      <Harness saved={[]} task={taskOf("summarize", "generate", 0)} />
    );
    const panel = document.querySelector("[aria-label='Step']");

    expect({
      title: panel?.querySelector("h2")?.textContent.startsWith("Summarize"),
      kind: panel?.querySelector("h2")?.nextElementSibling?.textContent,
      instructions: textbox("Instructions")?.value,
      reads: buttonNamed("Customer: Customer") !== undefined,
      answers: named("Field name").map((each) => each.value),
      rows: rows(),
      saving: panel?.textContent.includes("Discard"),
    }).toStrictEqual({
      title: true,
      kind: "Ask AI",
      instructions: "Summarise the request",
      reads: true,
      answers: ["Brief", "Urgent"],
      rows: [
        ["What it readsCustomer", "false"],
        ["What it answersBrief and Urgent", "false"],
        ["More optionsStops trying after 2 hours", "false"],
      ],
      saving: false,
    });
  });

  it("opens the row of a field asked for as a formula, however it is reached, and lets it be closed again", async () => {
    await shown(
      <Harness
        // One with a rule: only what is set is offered as its formula.
        initial={updateStep(workflow, "/steps/0", {
          if: { $expr: "args.customer != ''" },
        })}
        saved={[]}
        task={taskOf("summarize", "generate", 0)}
      />
    );
    await showFormula("What it reads");
    const reads = rows();
    await showFormula("Runs only when");
    const both = rows();
    await act$(() => {
      document
        .querySelector<HTMLElement>("[data-slot='panel-row'] button")
        ?.click();
    });

    expect([reads, both, rows()]).toStrictEqual([
      [
        ["What it reads", "true"],
        ["What it answersBrief and Urgent", "false"],
        [
          "More optionsStops trying after 2 hours · Runs only sometimes",
          "false",
        ],
      ],
      [
        ["What it reads", "true"],
        ["What it answersBrief and Urgent", "false"],
        ["More options", "true"],
      ],
      [
        ["What it readsCustomer", "false"],
        ["What it answersBrief and Urgent", "false"],
        ["More options", "true"],
      ],
    ]);
  });

  it.each([
    {
      kind: "Ask AI",
      written: ["What it reads"],
      step: {
        type: "generate",
        instructions: "Summarise the request",
        input: {},
        returns: { kind: "string" },
      },
    },
    {
      kind: "a connected action",
      written: ["What it's given"],
      step: {
        type: "call",
        connection: "mail",
        action: "mail.send",
        args: {},
      },
    },
    {
      kind: "Prepare data",
      written: ["What later steps can use"],
      step: { type: "value", value: { total: 1 } },
    },
    {
      kind: "Stop",
      written: [],
      step: {
        type: "raise",
        error: { code: "invoice.rejected", message: "Rejected" },
      },
    },
    {
      kind: "Finish",
      written: ["What it returns"],
      step: { type: "end", result: {} },
    },
    { kind: "a wait", written: [], step: { type: "wait", for: "1 day" } },
  ])(
    "has the rule of $kind under More options, not in its menu, and saves one added and taken out there",
    async ({ step, written }) => {
      const saved: Record<string, unknown>[] = [];
      await shown(
        <Harness
          initial={withStep({ ...step, id: "it" })}
          saved={saved}
          task={taskOf("it", step.type, 3)}
        />
      );
      const closed = rows().at(-1);
      await press("More actions");
      const offered = options();
      const lines = [...document.querySelectorAll("[role='menu'] > *")].map(
        (each) => each.getAttribute("role")
      );
      await press("More options");
      const rest = ["Runs only when", "Always runs.", "Add rule"].filter(
        (words) => document.body.textContent.includes(words)
      );
      await press("Add rule");
      await pick("Customer");
      const ruled = document.body.textContent.includes("Always runs.");
      await press("Remove this rule");

      expect({
        closed,
        offered,
        lines,
        rest,
        ruled,
        cleared: document.body.textContent.includes("Always runs."),
        saved,
      }).toStrictEqual({
        closed: ["More options", "false"],
        offered: [
          "Duplicate",
          ...written.map((label) => `Edit “${label}” as a formula`),
          "Copy its name for formulas",
          "Delete",
        ],
        lines: [
          "menuitem",
          "separator",
          ...written.map(() => "menuitem"),
          "menuitem",
          "separator",
          "menuitem",
        ],
        rest: ["Runs only when", "Always runs.", "Add rule"],
        ruled: false,
        cleared: true,
        saved: [{ if: { $expr: 'args.customer == ""' } }, { if: undefined }],
      });
    }
  );

  it("keeps a rule of its own added and not saved as the panel closes and opens again, to save by Try again", async () => {
    const saved: Record<string, unknown>[] = [];
    const summarize = taskOf("summarize", "generate", 0);
    let refused = true;
    const editor = (open: boolean) => (
      <I18nProvider i18n={i18n}>
        <KeepUnsaved source={workflow}>
          {open ? (
            <Harness
              key={summarize.id}
              refuses={() => refused}
              saved={saved}
              task={summarize}
            />
          ) : null}
        </KeepUnsaved>
      </I18nProvider>
    );
    await shown(null);
    await draw(editor(true));
    await openMore();
    await press("Add rule");
    await pick("Customer");
    await draw(editor(false));
    await draw(editor(true));
    await openMore();
    const kept = document.body.textContent.includes("Runs only when");
    refused = false;
    await press("Try again");

    expect({
      kept,
      saved: saved.map((fields) => Object.keys(fields)),
    }).toStrictEqual({ kept: true, saved: [["if"]] });
  });

  it("gives a branch no rule of its own to set, and shows one the draft holds until it is taken out", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(<Harness saved={[]} task={taskOf("check", "if", 1)} />);
    const bare = rows();
    await draw(
      <I18nProvider i18n={i18n}>
        <Harness
          initial={updateStep(workflow, "/steps/1", {
            if: { $expr: "args.customer != ''" },
          })}
          key="ruled"
          saved={saved}
          task={taskOf("check", "if", 1)}
        />
      </I18nProvider>
    );
    const ruled = rows();
    await openMore();
    const shows = document.body.textContent.includes("Runs only when");
    await press("Remove this rule");

    expect({ bare, ruled, shows, saved, after: rows() }).toStrictEqual({
      bare: [],
      ruled: [["More optionsRuns only sometimes", "false"]],
      shows: true,
      saved: [{ if: undefined }],
      after: [],
    });
  });

  it.each([
    {
      how: "finished, and the rule then taken out",
      settle: async () => {
        await typeInto(numbers()[0], "9");
        await leave(numbers()[0]);
        await press("Remove this rule");
      },
      saves: [{ if: { $expr: "args.amount > 9" } }, { if: undefined }],
    },
    {
      how: "thrown away",
      settle: async () => {
        await press("Discard");
      },
      saves: [],
    },
  ])(
    "keeps a branch's rule in place while what is typed in it is unsaved, though someone else takes the rule out, until it is $how",
    async ({ settle, saves }) => {
      const saved: Record<string, unknown>[] = [];
      const ruled = withFirst({
        id: "check",
        type: "if",
        if: { $expr: "args.amount > 5" },
        condition: { $expr: "true" },
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        then: [],
      });
      const bare = updateStep(ruled, "/steps/0", { if: undefined });
      const page = (external?: string) => (
        <I18nProvider i18n={i18n}>
          <Harness
            external={external}
            initial={ruled}
            saved={saved}
            task={taskOf("check", "if", 0)}
          />
        </I18nProvider>
      );
      const guard = () => ({
        rows: rows(),
        shown: document.body.textContent.includes("Runs only when"),
        number: numbers()[0]?.value,
      });
      await shown(null);
      await draw(page());
      await openMore();
      await typeInto(numbers()[0], "-");
      await draw(page(bare));
      const taken = guard();
      await press("Use what I typed");
      const used = guard();
      await settle();

      expect({ taken, used, saved, after: rows() }).toStrictEqual({
        taken: {
          rows: [["More options", "true"]],
          shown: true,
          number: undefined,
        },
        used: { rows: [["More options", "true"]], shown: true, number: "-" },
        saved: saves,
        after: [],
      });
    }
  );

  it("shows a rule of its own the draft holds on any step, and keeps its place to add to once its last rule is taken out", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({
          id: "finish",
          type: "end",
          if: { $expr: "args.amount > 5" },
          result: {},
        })}
        saved={saved}
        task={taskOf("finish", "end", 0)}
      />
    );
    const closed = rows();
    await act$(() => {
      document
        .querySelector<HTMLElement>("[data-slot='panel-row'] button")
        ?.click();
    });
    await press("Remove this rule");

    expect({
      closed,
      open: rows(),
      saved,
      always: document.body.textContent.includes("Always runs."),
    }).toStrictEqual({
      closed: [["More optionsRuns only sometimes", "false"]],
      open: [["More options", "true"]],
      saved: [{ if: undefined }],
      always: true,
    });
  });

  it("says what a field is for behind the info mark beside its name, and what is still needed in the panel itself", async () => {
    await shown(null);
    await draw(
      panelOf({
        id: "it",
        type: "raise",
        error: { code: "invoice.rejected", message: "Rejected" },
      })
    );
    const why = infoOf("Why it stops");
    // Closed, its More options says nothing only formulas read.
    const stopRows = rows();
    const inline = saidInline(
      "The workflow stops here and shows this message. Inside a Try step, its other path takes over."
    );
    await draw(panelOf({ id: "it", type: "forEach", items: { $expr: "" } }));

    expect({
      why,
      inline,
      noList: saidInline(
        "There is no list yet. Add one to the trigger, or a step before this one that gives a list."
      ),
      loop: infoOf("Goes through"),
      stopRows,
    }).toStrictEqual({
      why: "The workflow stops here and shows this message. Inside a Try step, its other path takes over.",
      inline: false,
      noList: true,
      loop: "The steps inside run once for each item, one after another.",
      stopRows: [["More options", "false"]],
    });
  });

  it("opens the row that waits for its builder, says a kind once, and folds away what an approval may do without", async () => {
    await shown(null);

    expect({
      untold: await opensWith({
        id: "ask",
        type: "generate",
        title: "Ask AI",
        instructions: "",
        input: {},
        returns: { kind: "string" },
      }),
      // What it is told holds data already.
      told: await opensWith({
        id: "answer",
        type: "generate",
        // oxlint-disable-next-line no-template-curly-in-string -- an expression
        instructions: { $expr: "`Answer ${args.customer}`" },
        input: {},
        returns: { kind: "string" },
      }),
      approval: await opensWith({ ...approval, timeout: "3 days" }),
      untimed: await opensWith({ ...approval, id: "untimed" }),
    }).toStrictEqual({
      untold: {
        kind: undefined,
        rows: [
          ["What it reads", "true"],
          ["What it answersText", "false"],
          ["More options", "false"],
        ],
      },
      told: {
        kind: "Ask AI",
        rows: [
          ["What it readsNothing yet", "false"],
          ["What it answersText", "false"],
          ["More options", "false"],
        ],
      },
      approval: {
        kind: "Ask a person",
        rows: [
          ["Details they seeOnly the question", "false"],
          ["More optionsWaits up to 3 days", "false"],
        ],
      },
      // For ever, unless its builder says otherwise: said while closed too.
      untimed: {
        kind: "Ask a person",
        rows: [
          ["Details they seeOnly the question", "false"],
          ["More optionsNo time limit", "false"],
        ],
      },
    });
  });

  it("sets a branch by rules picked and typed, joined as the person says, never a formula", async () => {
    const saved: Record<string, unknown>[] = [];
    const initial = updateStep(workflow, "/steps/1", {
      condition: { $expr: "true" },
    });
    await shown(
      <Harness
        initial={initial}
        saved={saved}
        task={taskOf("check", "if", 1)}
      />
    );
    await press("Add rule");
    const listed = options();
    await pick("Urgent");
    await press("Add rule");
    await pick("Customer");
    await press("How Customer is compared: is");
    await pick("contains");
    const value = textbox("Compare Customer with");
    await typeInto(value, 'A "quoted" customer');
    await leave(value);
    await press("How the rules count: and");
    await pick("Any of these is true");
    const text = JSON.stringify('A "quoted" customer');

    expect({
      listed,
      last: saved.at(-1),
      checked: checked(saved),
    }).toStrictEqual({
      // From more than one place, so each says which.
      listed: ["CustomerTrigger", "BriefSummarize", "UrgentSummarize"],
      last: {
        condition: {
          $expr: `summarize.urgent || args.customer.includes(${text})`,
        },
      },
      checked: [],
    });
  });

  it("keeps a rule nobody can say in words as Grasp wrote it, beside the ones a person changes", async () => {
    const saved: Record<string, unknown>[] = [];
    const formula = "args.customer.length % 2 === 1";
    await shown(
      <Harness
        initial={updateStep(workflow, "/steps/1", {
          condition: { $expr: `summarize.urgent === true && ${formula}` },
        })}
        saved={saved}
        task={taskOf("check", "if", 1)}
      />
    );
    const opened = saved.length;
    const panel = document.querySelector("[aria-label='Step']")?.textContent;
    await press("How Urgent is compared: is yes");
    await pick("is no");

    expect({
      opened,
      formula: panel?.includes(formula),
      about: infoOf("this rule"),
      edit: buttonNamed(`Edit custom rule: ${formula}`)?.textContent,
      saved,
    }).toStrictEqual({
      opened: 0,
      formula: true,
      about: "Written as a formula. Edit it directly or ask Grasp in the chat.",
      edit: "Edit",
      saved: [{ condition: { $expr: `!summarize.urgent && ${formula}` } }],
    });
  });

  it("opens a choice under its own title with what is the whole choice's, and each path, the first too, by its name and rule alone", async () => {
    await shown(null);
    const later = pathTask("larger", "Large", "/steps/1/else/0", []);
    const first = pathTask("check", "Small", "/steps/1", [later]);

    expect({
      whole: await pathShows(first, "check"),
      first: await pathShows(first, firstPathOf("check")),
      later: await pathShows(later, "larger"),
    }).toStrictEqual({
      whole: {
        name: "Choose a size",
        kind: "Branch",
        fields: [],
        rule: [],
        order: true,
        // A choice is a rule already: no empty rule of its own waits under it.
        rows: [],
        offers: ["Duplicate the whole branch", "Delete the whole branch"],
        saved: [{ title: "Tiny" }],
      },
      first: {
        name: "Small",
        // A path says the branch it is of, under its own name.
        kind: "Path of “Choose a size”",
        fields: [],
        rule: ["Takes this path when"],
        order: false,
        rows: [],
        offers: [
          "Edit “Takes this path when” as a formula",
          "Delete this path",
        ],
        saved: [{ case: "Tiny" }],
      },
      later: {
        name: "Large",
        kind: "Path of “Choose a size”",
        fields: [],
        rule: ["If no earlier path matches"],
        order: false,
        rows: [],
        offers: [
          "Edit “If no earlier path matches” as a formula",
          "Delete this path",
        ],
        saved: [{ case: "Tiny" }],
      },
    });
  });

  it("lists a branch's paths in the order they are checked, each with what takes it, then Otherwise, and opens each path from there", async () => {
    const opened: string[] = [];
    const later = pathTask("larger", "Large", "/steps/1/else/0", []);
    const first = pathTask("check", "Small", "/steps/1", [later]);
    await shown(
      <Harness
        initial={choice}
        onOpen={(open) => {
          opened.push(open);
        }}
        saved={[]}
        summaries={
          new Map([
            ["check", "Size = small"],
            ["larger", "Size = large"],
          ])
        }
        task={{ ...first, label: "Choose a size" }}
      />
    );
    const paths = [
      ...document.querySelectorAll("ol[aria-label='Paths'] > li"),
    ].map((each) => [each.textContent, each.querySelector("button") !== null]);
    await press("SmallSize = small");
    await press("LargeSize = large");

    expect({ paths, opened }).toStrictEqual({
      paths: [
        ["SmallSize = small", true],
        ["LargeSize = large", true],
        // It opens nothing of its own: what runs then is on the canvas.
        ["OtherwiseWhen no path above matches", false],
      ],
      opened: [firstPathOf("check"), "larger"],
    });
  });

  it("asks a new path for its first rule, which no run takes till then nor once its rules are gone", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={updateStep(choice, "/steps/1/else/0", {
          condition: { $expr: " false " },
        })}
        saved={saved}
        task={pathTask("larger", "Large", "/steps/1/else/0", [])}
      />
    );
    const before = takesNone();
    await press("Add rule");
    await pick("Urgent");
    const ruled = takesNone();
    await press("Remove this rule");

    expect({ before, ruled, after: takesNone(), saved }).toStrictEqual({
      before: true,
      ruled: false,
      after: true,
      saved: [
        { condition: { $expr: "summarize.urgent" } },
        { condition: { $expr: "false" } },
      ],
    });
  });

  it("says where a run goes when a Yes or No branch's rule doesn't hold, as rules and as a formula, but not without a rule nor on a named path", async () => {
    const label = "Takes the Yes path when";
    const says = () =>
      [
        label,
        "Otherwise continues on No.",
        "No rule yet, so every run takes the Yes path.",
      ].filter((words) => document.body.textContent.includes(words));
    await shown(
      <Harness
        initial={updateStep(workflow, "/steps/1", {
          condition: { $expr: "summarize.urgent" },
        })}
        saved={[]}
        task={taskOf("check", "if", 1)}
      />
    );
    const rules = says();
    await showFormula(label);
    const formula = { value: fieldOf(label)?.value, says: says() };
    await press("Show fields");
    await press("Remove this rule");
    const none = says();
    await showFormula(label);
    const noFormula = says();
    /** What it says as `text` is typed over a rule, then as its fields. */
    const typedOver = async (text: string) => {
      await typeInto(fieldOf(label), "summarize.urgent");
      const ruled = says();
      await typeInto(fieldOf(label), text);
      const typed = says();
      await press("Show fields");
      const fields = says();
      await showFormula(label);
      return { ruled, typed, fields };
    };
    const spaces = await typedOver("   ");
    const always = await typedOver("true");
    const padded = await typedOver(" true ");
    await draw(
      <I18nProvider i18n={i18n}>
        <Harness
          initial={updateStep(workflow, "/steps/1", {
            condition: { $expr: " true " },
          })}
          key="padded"
          saved={[]}
          task={taskOf("check", "if", 1)}
        />
      </I18nProvider>
    );
    const opened = says();
    await draw(
      <I18nProvider i18n={i18n}>
        <Harness
          initial={choice}
          key="path"
          open={firstPathOf("check")}
          saved={[]}
          task={pathTask("check", "Small", "/steps/1", [])}
        />
      </I18nProvider>
    );

    const withoutRule = {
      ruled: [label, "Otherwise continues on No."],
      typed: [label],
      fields: [label, "No rule yet, so every run takes the Yes path."],
    };
    expect({
      rules,
      formula,
      none,
      noFormula,
      spaces,
      always,
      padded,
      opened,
      path: says(),
    }).toStrictEqual({
      rules: [label, "Otherwise continues on No."],
      formula: {
        value: "summarize.urgent",
        says: [label, "Otherwise continues on No."],
      },
      none: [label, "No rule yet, so every run takes the Yes path."],
      noFormula: [label],
      spaces: withoutRule,
      always: withoutRule,
      padded: withoutRule,
      opened: [label, "No rule yet, so every run takes the Yes path."],
      path: [],
    });
  });

  it("shows a condition that doesn't read as its text, to put right by hand", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(<Harness saved={saved} task={taskOf("check", "if", 1)} />);
    const rule = fieldOf("Takes the Yes path when");
    await typeInto(rule, "summarize.urgent == true");
    await leave(rule);
    // Its text stays under the caret until its builder asks for the rules.
    const typing = fieldOf("Takes the Yes path when")?.value;
    await press("Show fields");

    expect({
      typing,
      rules: buttonNamed("Rule about: Urgent") !== undefined,
      saved,
    }).toStrictEqual({
      typing: "summarize.urgent == true",
      rules: true,
      saved: [{ condition: { $expr: "summarize.urgent == true" } }],
    });
  });

  it("reads text that holds nothing but spaces as a rule, and changes a custom rule as its formula until its fields are asked for", async () => {
    const saved: Record<string, unknown>[] = [];
    const shownWith = async (formula: string) => {
      await draw(
        <I18nProvider i18n={i18n}>
          <Harness
            initial={updateStep(choice, "/steps/1/else/0", {
              condition: { $expr: formula },
            })}
            key={formula}
            saved={saved}
            task={pathTask("larger", "Large", "/steps/1/else/0", [])}
          />
        </I18nProvider>
      );
    };
    await shown(null);
    await shownWith('args.customer.trim() === ""');
    const empty = {
      about: buttonNamed("Rule about: Customer") !== undefined,
      op: buttonNamed("How Customer is compared: is empty") !== undefined,
      custom: buttonNamed("More about this rule") !== undefined,
    };

    const formula =
      'args.customer.startsWith("VIP_") || args.customer.length > 6';
    await shownWith(formula);
    const custom = {
      // No part of it reads as a rule: it is one.
      rules: document.querySelectorAll("button[aria-label='Remove this rule']")
        .length,
      formula: document.body.textContent.includes(formula),
    };
    await press(`Edit custom rule: ${formula}`);
    const field = fieldOf("If no earlier path matches");
    const editing = {
      value: field?.value,
      focused: document.activeElement === field,
      caret: field?.selectionStart,
    };
    await typeInto(field, 'args.customer == "Acme"');
    await leave(field);
    await press("Show fields");

    expect({
      empty,
      custom,
      editing,
      rules: buttonNamed("Rule about: Customer") !== undefined,
      saved,
    }).toStrictEqual({
      empty: { about: true, op: true, custom: false },
      custom: { rules: 1, formula: true },
      editing: { value: formula, focused: true, caret: formula.length },
      rules: true,
      saved: [{ condition: { $expr: 'args.customer == "Acme"' } }],
    });
  });

  it("keeps a pick for an Ask AI step's instructions in what it reads, under a name it writes in the words", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness saved={saved} task={taskOf("greet", "generate", 2)} />
    );
    await press("Insert data into Instructions");
    await pick("Customer");

    expect(saved).toStrictEqual([
      {
        instructions: "Say hello to customer",
        input: { customer: { $expr: "args.customer" } },
      },
    ]);
  });

  it("asks people and teams a builder who isn't an admin may name, by name, and keeps whom it can't name", async () => {
    const saved: Record<string, unknown>[] = [];
    const asked: string[] = [];
    await shown(
      onCore(
        {
          // What core answers any builder of the workflow; the members list
          // is an admin's alone, so asking it would fail this test.
          workflowResources: {
            members: {
              candidates: async (id: string) => {
                asked.push(id);
                return await Promise.resolve({
                  people: [{ id: "u_eva", name: "Eva Jansen" }],
                  teams: [{ id: "t_fin", name: "Finance" }],
                });
              },
            },
          },
        },
        <Harness
          initial={withStep({
            id: "approve",
            type: "decide",
            decision: "approval",
            recipients: ["role:admin", "person:u_gone"],
            prompt: "Can it go ahead?",
            input: {},
            timeout: "1 day",
          })}
          saved={saved}
          task={taskOf("approve", "decide", 3)}
          workflow="wf_1"
        />
      )
    );
    await untilShown("ul[aria-label='Who decides']");
    const before = people();
    await press("Add someone");
    const offered = options();
    await pick("Eva Jansen");
    await press("Add someone");
    await pick("Finance");
    await press("Remove Everyone with the Admin role");

    expect({
      asked,
      before,
      offered,
      after: people(),
      last: saved.at(-1),
      checked: checked(saved),
    }).toStrictEqual({
      asked: ["wf_1"],
      before: [
        "Everyone with the Admin role",
        "Someone whose name isn't shown here",
      ],
      offered: [
        // Her initials, on her face.
        "EJEva Jansen",
        "Finance",
        "Everyone with the Builder role",
        "Everyone with the User role",
      ],
      after: ["Someone whose name isn't shown here", "Eva Jansen", "Finance"],
      last: { recipients: ["person:u_gone", "person:u_eva", "team:t_fin"] },
      checked: [],
    });
  });

  it("swaps the only one asked for someone else in one choice, never saving nobody", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({
          id: "approve",
          type: "decide",
          decision: "approval",
          recipients: ["role:admin"],
          prompt: "Can it go ahead?",
          input: {},
        })}
        saved={saved}
        task={taskOf("approve", "decide", 3)}
      />
    );
    await press("Change Everyone with the Admin role");
    const offered = options();
    await pick("Everyone with the Builder role");

    expect({ offered, now: people(), saved }).toStrictEqual({
      offered: [
        "Everyone with the Builder role",
        "Everyone with the User role",
      ],
      now: ["Everyone with the Builder role"],
      saved: [{ recipients: ["role:builder"] }],
    });
  });

  it("keeps who is asked when their names can't be read, and says so", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      onCore(
        {
          workflowResources: {
            members: {
              candidates: async () =>
                await Promise.reject(new Error("Not just now.")),
            },
          },
        },
        <Harness
          initial={withStep({
            id: "approve",
            type: "decide",
            decision: "approval",
            recipients: ["person:u_eva"],
            prompt: "Can it go ahead?",
            input: {},
          })}
          saved={saved}
          task={taskOf("approve", "decide", 3)}
          workflow="wf_1"
        />
      )
    );
    await untilShown("[data-slot='error-text'], [role='alert']");
    await press("Add someone");
    await pick("Everyone with the Admin role");

    expect({
      said: document.body.textContent.includes("Who is chosen stays as it is."),
      saved,
    }).toStrictEqual({
      said: true,
      saved: [{ recipients: ["person:u_eva", "role:admin"] }],
    });
  });

  it("puts data among a question's words by name, and shows them again as they were typed", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({
          id: "approve",
          type: "decide",
          decision: "approval",
          recipients: ["role:admin"],
          prompt: "Approve ",
          input: {},
        })}
        saved={saved}
        task={taskOf("approve", "decide", 3)}
      />
    );
    await press("Insert data into Question");
    await pick("Customer");
    const question = textbox("Question");
    await typeInto(question, `${question?.value ?? ""} for $5?`);
    await leave(question);

    expect({
      shown: textbox("Question")?.value,
      saved,
      checked: checked(saved),
    }).toStrictEqual({
      shown: "Approve {Customer} for $5?",
      // oxlint-disable-next-line no-template-curly-in-string -- the expression it writes
      saved: [{ prompt: { $expr: "`Approve ${args.customer} for \\$5?`" } }],
      checked: [],
    });
  });

  it("waits only for events the draft knows, and says where a reply must go", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({
          id: "hear",
          type: "waitForEvent",
          events: "replies",
          eventType: "grasp.email.reply",
          timeout: "1 day",
        })}
        saved={saved}
        task={taskOf("hear", "waitForEvent", 3)}
      />
    );
    const panel = document.querySelector("[aria-label='Step']")?.textContent;
    const event = document.querySelector<HTMLElement>("[role='combobox']");
    // What it says, not the hidden copy a form would send.
    const chosen = event?.textContent;
    await act$(() => {
      event?.click();
    });

    expect({
      event: chosen,
      offered: options(),
      where: panel?.includes("No reply can reach this step yet"),
      match: textbox("Detail of the event"),
      saved,
    }).toStrictEqual({
      event: "Someone replies to this workflow's email",
      offered: ["Someone replies to this workflow's email"],
      where: true,
      match: undefined,
      saved: [],
    });
  });

  it("goes through a list picked by name", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep(
          { id: "each", type: "forEach", items: { $expr: "[]" }, do: [] },
          {
            args: {
              kind: "object",
              fields: {
                customer: { kind: "string" },
                orderLines: { kind: "array", item: { kind: "string" } },
              },
            },
          }
        )}
        saved={saved}
        task={taskOf("each", "forEach", 3)}
      />
    );
    await press("Goes through: Choose a list");
    const listed = options();
    await pick("Order lines");

    expect({ listed, saved, checked: checked(saved) }).toStrictEqual({
      listed: ["Order lines"],
      saved: [{ items: { $expr: "args.orderLines" } }],
      checked: [],
    });
  });

  it("shows what a step passes on as fields, a nested one and a formula too, and changes only what is typed", async () => {
    const saved: Record<string, unknown>[] = [];
    const args = {
      subject: "Hello",
      message: { urgent: false, copies: ["a@acme.test"] },
      total: { $expr: "1 ** 1" },
    };
    await shown(
      <Harness
        initial={withStep({
          id: "send",
          type: "call",
          connection: "mail",
          action: "mail.send",
          args,
        })}
        saved={saved}
        task={taskOf("send", "call", 3)}
      />
    );
    // What it does in its app, without the app's name said twice.
    const kind = document.querySelector("h2")?.nextElementSibling?.textContent;
    const formula = textbox("Total")?.value;
    const subject = textbox("Subject");
    await typeInto(subject, "Hello there");
    await leave(subject);
    await act$(() => {
      document
        .querySelector<HTMLElement>("[role='switch'][aria-label='Urgent']")
        ?.click();
    });

    expect({
      kind,
      formula,
      last: saved.at(-1),
      checked: checked(saved),
    }).toStrictEqual({
      kind: "Mail · Send",
      formula: "1 ** 1",
      last: {
        args: {
          ...args,
          subject: "Hello there",
          message: { ...args.message, urgent: true },
        },
      },
      checked: [],
    });
  });

  it("keeps what is typed while someone else writes another field of the draft, and offers it back where they wrote that field", async () => {
    const task = taskOf("summarize", "generate", 0);
    const saved: Record<string, unknown>[] = [];
    const panel = (source: string, revision: number) => (
      <StepInspector
        catalog={new Map()}
        open={task.id}
        edits={{
          save: async (fields) => {
            saved.push(fields);
            return await Promise.resolve(true);
          },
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
        soulRefused={false}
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
    await typeInto(textbox("Instructions"), "Summarise it in a line");
    // Someone else (the chat's agent) writes the step's timeout.
    const timed = updateStep(workflow, task.pointer, { timeout: "1 hour" });
    await redrawn(timed, 2);
    const kept = textbox("Instructions")?.value;
    // Then its instructions.
    const written = updateStep(timed, task.pointer, {
      instructions: "List what they ask for",
    });
    await redrawn(written, 3);
    const theirs = textbox("Instructions")?.value;
    const said = document.body.textContent.includes(
      "“Instructions” changed while you were typing"
    );
    await press("Use what I typed");
    // One in a row that is closed again: the row opens to show theirs.
    await typeInto(named("Field name")[0], "summary");
    const [, closed] = rows();
    await redrawn(
      updateStep(written, task.pointer, { returns: objectOf({}) }),
      4
    );
    const [, opened] = rows();

    expect({
      kept,
      theirs,
      said,
      saved,
      row: [closed, opened],
    }).toStrictEqual({
      kept: "Summarise it in a line",
      theirs: "List what they ask for",
      said: true,
      saved: [{ instructions: "Summarise it in a line" }],
      row: [
        ["What it answersBrief and Urgent", "false"],
        ["What it answers", "true"],
      ],
    });
  });

  it("saves as a field is left, on Enter's shortcut and as the panel closes, with no Save to press nor Discard to mistake", async () => {
    const saved: Record<string, unknown>[] = [];
    const page = (task: DiagramTask) => (
      <I18nProvider i18n={i18n}>
        <Harness key={task.id} saved={saved} task={task} />
      </I18nProvider>
    );
    await shown(
      <Harness
        key="summarize"
        saved={saved}
        task={taskOf("summarize", "generate", 0)}
      />
    );
    await typeInto(textbox("Instructions"), "Left");
    const offered = ["Save", "Discard"].filter((name) => hasButton(name));
    await leave(textbox("Instructions"));
    // Closed by a key, or by another step opened, its field is never left.
    await typeInto(textbox("Instructions"), "Closed");
    await act$(() => {
      root?.render(page(taskOf("greet", "generate", 2)));
    });

    expect({ offered, saved }).toStrictEqual({
      offered: [],
      saved: [{ instructions: "Left" }, { instructions: "Closed" }],
    });
  });

  it("keeps what couldn't be saved until it is saved or discarded, across another step, and Discard never saves it", async () => {
    const saved: Record<string, unknown>[] = [];
    let refused = true;
    const panel = (task: DiagramTask, source = workflow) => (
      <KeepUnsaved source={source}>
        <Harness
          key={task.id}
          refuses={() => refused}
          saved={saved}
          task={task}
        />
      </KeepUnsaved>
    );
    const open = async (task: DiagramTask) => {
      await act$(() => {
        root?.render(<I18nProvider i18n={i18n}>{panel(task)}</I18nProvider>);
      });
    };
    const summarize = taskOf("summarize", "generate", 0);
    await shown(panel(summarize));
    await typeInto(textbox("Instructions"), "Try this");
    await leave(textbox("Instructions"));
    const said = document.body.textContent.includes("Not saved yet");
    await open(taskOf("greet", "generate", 2));
    await open(summarize);
    const back = textbox("Instructions")?.value;
    // It could be saved now: pressing Discard leaves the field first, by the
    // mouse or by Tab, and still saves nothing.
    refused = false;
    await act$(() => {
      textbox("Instructions")?.focus();
    });
    await leave(textbox("Instructions"));
    await press("Discard");
    await open(taskOf("greet", "generate", 2));
    await open(summarize);

    expect({
      said,
      back,
      saved,
      after: textbox("Instructions")?.value,
      quiet: !document.body.textContent.includes("Not saved yet"),
    }).toStrictEqual({
      said: true,
      back: "Try this",
      saved: [],
      after: "Summarise the request",
      quiet: true,
    });
  });

  it("drops what was typed in a step the draft has no more, and with the editor, so nothing of it lands on another", async () => {
    const without = JSON.stringify({ ...JSON.parse(workflow), steps: [] });
    const summarize = taskOf("summarize", "generate", 0);
    await shown(null);
    const typeAndClose = async () => {
      await draw(refusing(workflow, summarize));
      await typeInto(textbox("Instructions"), "Mine");
      await leave(textbox("Instructions"));
      await draw(refusing(workflow));
    };
    await typeAndClose();
    // Deleted, then made again under the same ID.
    await draw(refusing(without));
    await draw(refusing(workflow, summarize));
    const again = textbox("Instructions")?.value;
    await typeAndClose();
    // The editor closed, then opened by whoever comes next.
    await draw(null);
    await draw(refusing(workflow, summarize));

    expect([again, textbox("Instructions")?.value]).toStrictEqual([
      "Summarise the request",
      "Summarise the request",
    ]);
  });

  it("saves again by Try again what didn't go through", async () => {
    const saved: Record<string, unknown>[] = [];
    let refused = true;
    await shown(
      <Harness
        refuses={() => refused}
        saved={saved}
        task={taskOf("summarize", "generate", 0)}
      />
    );
    await typeInto(textbox("Instructions"), "Try this");
    await leave(textbox("Instructions"));
    refused = false;
    await press("Try again");

    expect({
      saved,
      quiet: !document.body.textContent.includes("Not saved yet"),
    }).toStrictEqual({ saved: [{ instructions: "Try this" }], quiet: true });
  });

  it("saves a choice made while the last one is still on its way, never taking its own save for someone else's", async () => {
    const saved: Record<string, unknown>[] = [];
    const gate = Promise.withResolvers<boolean>();
    await shown(
      <Harness
        saved={saved}
        task={taskOf("summarize", "generate", 0)}
        until={async () => {
          await gate.promise;
        }}
      />
    );
    await typeInto(named("Field name")[0], "complete");
    await leave(named("Field name")[0]);
    await choose("Kind of Complete", "boolean");
    await act$(() => {
      gate.resolve(true);
    });

    expect({
      said: document.body.textContent.includes("changed while you were typing"),
      last: saved.at(-1),
    }).toStrictEqual({
      said: false,
      last: {
        returns: {
          kind: "object",
          fields: {
            complete: { kind: "boolean" },
            urgent: { kind: "boolean" },
          },
        },
      },
    });
  });

  it("puts data in a question that has its name as plain text already, told apart from it, and leaves that text as it was", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({ ...approval, prompt: "Is {Customer} for " })}
        saved={saved}
        task={taskOf("approve", "decide", 3)}
      />
    );
    await press("Insert data into Question");
    await pick("Customer");
    await leave(textbox("Question"));

    expect({ last: saved.at(-1), checked: checked(saved) }).toStrictEqual({
      // oxlint-disable-next-line no-template-curly-in-string -- the expression it writes
      last: { prompt: { $expr: "`Is {Customer} for ${args.customer}`" } },
      checked: [],
    });
  });

  it("saves a time as its number is left and as its unit is chosen, in words that agree, and says what isn't one", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({
          id: "hear",
          type: "waitForEvent",
          events: "replies",
          eventType: "grasp.email.reply",
          timeout: "1 day",
        })}
        saved={saved}
        task={taskOf("hear", "waitForEvent", 3)}
      />
    );
    const one = unit();
    await typeInto(textbox("How many"), "3");
    await leave(textbox("How many"));
    const many = unit();
    await choose("Unit", "week");
    await typeInto(textbox("How many"), "");
    await leave(textbox("How many"));

    expect({
      one,
      many,
      saved,
      said: document.body.textContent.includes("Write a whole number above 0"),
    }).toStrictEqual({
      one: "Day",
      many: "Days",
      saved: [{ timeout: "3 days" }, { timeout: "3 weeks" }],
      said: true,
    });
  });

  it.each([
    {
      of: "a wait",
      step: { type: "wait", for: "1 day" },
      saves: [{ for: "3 days", until: undefined }],
    },
    {
      of: "a limit it may do without, left empty in between",
      step: { ...approval, timeout: "1 day" },
      left: true,
      saves: [{ timeout: undefined }, { timeout: "3 days" }],
    },
  ])(
    "keeps the unit of a time while its number is cleared and typed anew: $of",
    async ({ step, left = false, saves }) => {
      const saved: Record<string, unknown>[] = [];
      await shown(
        <Harness
          initial={withStep({ ...step, id: "it" })}
          saved={saved}
          task={taskOf("it", step.type, 3)}
        />
      );
      if (textbox("How many") === undefined) {
        await act$(() => {
          [...document.querySelectorAll<HTMLElement>("button[aria-expanded]")]
            .find(({ textContent }) => textContent.startsWith("More options"))
            ?.click();
        });
      }
      // As a keyboard does: into what has focus, given to it once.
      const count = textbox("How many");
      await act$(() => {
        count?.focus();
      });
      await typeInFocus("");
      const cleared = unit();
      if (left) {
        await leave(count);
      }
      await typeInFocus("3");
      const typed = [unit(), count?.value, document.activeElement === count];
      await leave(textbox("How many"));

      expect({ cleared, typed, saved }).toStrictEqual({
        cleared: "Days",
        typed: ["Days", "3", true],
        saved: saves,
      });
    }
  );

  it("says on a closed row what all a step is given comes from, where that is data as a whole or a formula, and leaves it as it was", async () => {
    const saved: Record<string, unknown>[] = [];
    const said = async (step: Record<string, unknown>, formula: string) => {
      await draw(
        <I18nProvider i18n={i18n}>
          <Harness
            initial={withStep(
              { ...step, id: "it", input: { $expr: formula } },
              {
                args: objectOf({ claim: objectOf({ id: { kind: "string" } }) }),
              }
            )}
            key={`${String(step.type)} ${formula}`}
            saved={saved}
            task={taskOf("it", String(step.type), 3)}
          />
        </I18nProvider>
      );
      return rows()[0];
    };
    const generate = {
      type: "generate",
      instructions: "Read it",
      returns: { kind: "string" },
    };
    await shown(null);

    expect({
      read: await said(generate, "args.claim"),
      worked: await said(generate, "{ id: args.claim.id }"),
      seen: await said(approval, "args.claim"),
      saved,
    }).toStrictEqual({
      read: ["What it readsClaim", "false"],
      worked: ["What it readsWorked out by a formula", "false"],
      seen: ["Details they seeClaim", "false"],
      saved: [],
    });
  });

  it("keeps the unit of a time cleared and not typed anew while another step is open", async () => {
    const source = withStep({ id: "it", type: "wait", for: "1 day" });
    const saved: Record<string, unknown>[] = [];
    const open = async (task: DiagramTask) => {
      await draw(
        <I18nProvider i18n={i18n}>
          <KeepUnsaved source={source}>
            <Harness initial={source} key={task.id} saved={saved} task={task} />
          </KeepUnsaved>
        </I18nProvider>
      );
    };
    await shown(null);
    await open(taskOf("it", "wait", 3));
    await typeInto(textbox("How many"), "");
    await leave(textbox("How many"));
    await open(taskOf("greet", "generate", 2));
    await open(taskOf("it", "wait", 3));
    const again = [textbox("How many")?.value, unit()];
    await typeInto(textbox("How many"), "3");
    await leave(textbox("How many"));

    expect({ again, saved }).toStrictEqual({
      again: ["", "Days"],
      saved: [{ for: "3 days", until: undefined }],
    });
  });

  it("says a step never runs, and what stops the run before it, not where that only may", async () => {
    await shown(null);

    expect([
      await saysNeverRuns(),
      await saysNeverRuns("args.late"),
    ]).toStrictEqual([true, false]);
  });

  it("saves a number among details as it is left and on Enter, whole and once, and nothing where it wasn't changed", async () => {
    const input = { limit: 5, note: "Keep me" };
    const saved: Record<string, unknown>[] = [];
    const ended: EndFields[] = [];
    const enter = async (field: Element | undefined) => {
      await act$(() => {
        field?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
      });
    };
    await shown(null);
    await draw(
      <I18nProvider i18n={i18n}>
        <Harness
          initial={withStep({
            id: "read",
            type: "generate",
            instructions: "Read it",
            input,
            returns: { kind: "string" },
          })}
          saved={saved}
          task={taskOf("read", "generate", 3)}
        />
      </I18nProvider>
    );
    const [limit] = numbers();
    await act$(() => {
      limit?.focus();
    });
    await leave(limit);
    const untouched = saved.length;
    await typeInto(limit, "12.5");
    const typing = saved.length;
    await leave(limit);
    const left = saved.length;
    await typeInto(limit, "40");
    await enter(limit);
    const same = numbers()[0] === limit && limit?.value === "40";
    await leave(limit);
    // Emptied and left, no number stands in for it: it is still to fill in.
    await typeInto(limit, "4");
    await typeInto(limit, "");
    await leave(limit);
    const back = limit?.value;

    await draw(
      <I18nProvider i18n={i18n}>
        <EndInspector
          locked={false}
          onClose={() => {}}
          onSave={async (fields) => {
            ended.push(fields);
            return await Promise.resolve(true);
          }}
          problems={[]}
          revision={1}
          source={JSON.stringify({
            steps: [],
            result: 5,
            returns: { kind: "number" },
          })}
        />
      </I18nProvider>
    );
    await typeInto(numbers()[0], "7");
    await leave(numbers()[0]);

    expect({
      counts: [untouched, typing, left],
      same,
      back,
      saved,
      ended,
    }).toStrictEqual({
      counts: [0, 0, 1],
      same: true,
      back: "",
      saved: [
        { input: { ...input, limit: 12.5 } },
        { input: { ...input, limit: 40 } },
      ],
      // What it is stays as the workflow says it: still a number.
      ended: [{ result: 7 }],
    });
  });

  it("keeps the formula of a wait's date under the caret while it is typed, and never saves an emptied one", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep(
          { id: "hold", type: "wait", until: { $expr: "args.due + 1000" } },
          {
            args: objectOf({
              due: { kind: "timestamp" },
              dueLater: { kind: "timestamp" },
            }),
          }
        )}
        saved={saved}
        task={taskOf("hold", "wait", 3)}
      />
    );
    const box = textbox("Date and time");
    // What is typed reads as a date of its own on the way to another.
    await typeInto(box, "args.due");
    const halfway = textbox("Date and time") === box;
    await typeInto(box, "");
    const emptied = textbox("Date and time") === box;
    await leave(box);
    const refused = {
      saved: saved.length,
      said: document.body.textContent.includes("Not saved yet"),
    };
    await typeInto(box, "args.dueLater");
    await leave(box);

    expect({ halfway, emptied, refused, saved }).toStrictEqual({
      halfway: true,
      emptied: true,
      refused: { saved: 0, said: true },
      saved: [{ for: undefined, until: { $expr: "args.dueLater" } }],
    });
  });

  it("names each part of a field of several apart, in a group of the field's name, and says of a Stop that it fails the run", async () => {
    await shown(null);
    await draw(panelOf({ id: "it", type: "wait", for: "1 day" }));
    const waits = partsNamed();
    await typeInto(textbox("How many"), "");
    await leave(textbox("How many"));
    const wrong = textbox("How many")?.getAttribute("aria-invalid");
    await draw(
      panelOf({
        id: "it",
        type: "waitForEvent",
        events: "hook",
        eventType: "invoice.paid",
        match: { field: "/id", equals: "x" },
        timeout: "1 day",
      })
    );
    await act$(() => {
      document
        .querySelector<HTMLElement>(
          "[data-slot='panel-row'] button[aria-expanded='false']"
        )
        ?.click();
    });
    const hears = partsNamed();
    await draw(
      panelOf({
        id: "it",
        type: "raise",
        error: { code: "invoice.rejected", message: "Rejected" },
      })
    );

    expect({
      waits,
      wrong,
      hears,
      stops: infoOf("Why it stops")?.startsWith(
        "The workflow stops here and shows this message."
      ),
    }).toStrictEqual({
      waits: { "Waits for": ["How it waits", "How many", "Unit"] },
      wrong: "true",
      hears: {
        "Match a specific event": ["Detail of the event", "is"],
        "Stops waiting after": ["How many", "Unit"],
      },
      stops: true,
    });
  });

  it("names the step that runs whatever people answer, and puts just that under Yes when asked", async () => {
    const moved: unknown[] = [];
    const send = {
      id: "sendInvoice",
      type: "call",
      connection: "mail",
      action: "mail.send",
      args: {},
    };
    const draft = documentOf(withStep(approval));
    const steps: unknown[] = Array.isArray(draft.steps) ? draft.steps : [];
    await shown(
      <Harness
        initial={JSON.stringify({ ...draft, steps: [...steps, send] })}
        onBranch={() => {}}
        onUnderYes={(seen, title) => {
          moved.push([seen.steps, title]);
        }}
        saved={[]}
        task={taskOf("approve", "decide", 3)}
      />
    );
    const said = document.body.textContent.includes(
      "“Send invoice” runs even if it isn't approved."
    );
    // One way on: what mends it.
    const plain = hasButton("Branch on the answer");
    await press("Run only after a yes");

    expect({ said, plain, moved }).toStrictEqual({
      said: true,
      plain: false,
      moved: [[["sendInvoice"], "Is it approved?"]],
    });
  });

  it("warns where the answer is only read as data and where steps go on after a branch on it, never where a step's own rule acts on it or a branch ends the run", async () => {
    const comment = {
      $expr: "approve.timedOut === false ? approve.payload?.comment : null",
    };
    const yes = { $expr: "approve.timedOut === false && approve.approved" };
    const send = {
      id: "sendInvoice",
      type: "call",
      connection: "mail",
      action: "mail.send",
      args: { note: comment },
    };
    const branch = {
      id: "check",
      type: "if",
      condition: yes,
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
    };
    const stop = {
      id: "stop",
      type: "raise",
      error: { code: "refund.declined", message: "Declined." },
    };
    const draft = documentOf(withStep(approval));
    let isEmpty = false;
    const seen = async (after: readonly Record<string, unknown>[]) => {
      await draw(
        <I18nProvider i18n={i18n}>
          <Harness
            initial={JSON.stringify({ ...draft, steps: [approval, ...after] })}
            key={JSON.stringify(after)}
            onBranch={() => {}}
            onUnderYes={() => {}}
            readers={["Something"]}
            saved={[]}
            task={taskOf("approve", "decide", 0)}
          />
        </I18nProvider>
      );
      // A line with nothing to press keeps no room for it.
      isEmpty ||=
        document.querySelector("[data-slot='alert-action']:empty") !== null;
      return [
        document.body.textContent.includes("even if it isn't approved"),
        hasButton("Run only after a yes"),
        hasButton("Branch on the answer"),
      ];
    };
    await shown(null);

    expect({
      data: await seen([send]),
      guarded: await seen([{ ...send, if: yes }]),
      some: await seen([
        { ...send, if: yes },
        { ...send, id: "log" },
      ]),
      emptyBranch: await seen([branch, send]),
      // Both ways do something, then meet: what follows runs after either.
      filledBranch: await seen([
        // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
        { ...branch, then: [{ ...send, id: "pay" }], else: [mail("tell")] },
        send,
      ]),
      // A no ends the run, so nothing after the branch runs on one.
      endsOnNo: await seen([{ ...branch, else: [stop] }, send]),
      onlyBranch: await seen([branch]),
      // Asked something else of it: a branch there already, but not for a yes.
      ownBranch: await seen([
        { ...branch, condition: { $expr: "approve.approved" } },
        send,
      ]),
      // It stops on an empty comment: a no with one goes on.
      onComment: await seen([
        {
          ...branch,
          condition: {
            $expr: "approve.timedOut === false && approve.payload?.comment",
          },
          else: [stop],
        },
        send,
      ]),
      // A yes, or a no with a comment.
      yesOrComment: await seen([
        {
          ...send,
          if: {
            $expr:
              "approve.timedOut === false && (approve.approved || approve.payload?.comment)",
          },
        },
      ]),
      // A no ends the run; nobody answering doesn't, and is no yes either.
      stopsOnNo: await seen([
        {
          ...branch,
          condition: {
            $expr: "approve.timedOut === false && !approve.approved",
          },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [stop],
        },
        send,
      ]),
      // Whichever of two: not read any further, so it warns.
      stopsOnEither: await seen([
        {
          ...branch,
          condition: {
            $expr: "approve.timedOut || approve.approved === false",
          },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [stop],
        },
        send,
      ]),
      // More than a yes is asked, or a no itself: neither runs on both.
      yesAndMore: await seen([
        { ...send, if: { $expr: "approve.approved && args.customer != ''" } },
      ]),
      onlyOnNo: await seen([
        {
          ...send,
          if: { $expr: "approve.timedOut === false && !approve.approved" },
        },
      ]),
      // Sent within the branch, on a comment alone.
      withinComment: await seen([
        {
          ...branch,
          condition: { $expr: "approve.payload?.comment != null" },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [send],
        },
      ]),
      // On whether anyone answered: a yes and a no go the same way still.
      onAnswered: await seen([
        { ...branch, condition: { $expr: "approve.timedOut" } },
        send,
      ]),
      // Only whether nobody answered: a no goes on all the same.
      onlyInTime: await seen([
        { ...send, if: { $expr: "approve.timedOut === false" } },
      ]),
    }).toStrictEqual({
      data: [true, true, false],
      guarded: [false, false, false],
      some: [true, false, true],
      emptyBranch: [true, true, false],
      filledBranch: [true, true, false],
      endsOnNo: [false, false, false],
      onlyBranch: [false, false, false],
      ownBranch: [true, false, false],
      onComment: [true, false, true],
      yesOrComment: [true, false, true],
      stopsOnNo: [true, false, false],
      stopsOnEither: [true, false, false],
      yesAndMore: [false, false, false],
      onlyOnNo: [false, false, false],
      withinComment: [true, false, true],
      onAnswered: [true, false, true],
      onlyInTime: [true, false, true],
    });
    expect(isEmpty).toBeFalsy();
  });

  it("says which email a reply answers, that it may not have been sent, or that none is, by what runs before the wait", async () => {
    const wait = {
      id: "hear",
      type: "waitForEvent",
      events: "replies",
      eventType: "grasp.email.reply",
      timeout: "1 day",
    };
    const draft = documentOf(withStep(approval));
    const said = async (steps: readonly Record<string, unknown>[]) => {
      const at = steps.findIndex(({ id }) => id === "hear");
      const page = (
        <I18nProvider i18n={i18n}>
          <Harness
            initial={JSON.stringify({ ...draft, steps })}
            key={JSON.stringify(steps)}
            saved={[]}
            task={taskOf("hear", "waitForEvent", at)}
          />
        </I18nProvider>
      );
      await draw(page);
      const { textContent } = document.body;
      return [
        ["sure", "Hears replies to Ask them"],
        ["maybe", "Ask them may not run before this step."],
        ["none", "Send an email in a step before this one"],
      ]
        .filter(([, words = ""]) => textContent.includes(words))
        .map(([state]) => state);
    };
    await shown(null);
    const branch = {
      id: "maybe",
      type: "if",
      condition: { $expr: "true" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [mail("askThem")],
    };

    expect({
      before: await said([mail("askThem"), wait]),
      later: await said([wait, mail("askThem")]),
      otherWay: await said([branch, wait]),
      skipped: await said([
        { ...mail("askThem"), if: { $expr: 'args.customer != ""' } },
        wait,
      ]),
    }).toStrictEqual({
      before: ["sure"],
      later: ["none"],
      otherWay: ["maybe"],
      skipped: ["maybe"],
    });
  });

  it("raises no alarm over an approval nothing runs after, and warns where something does, past the branch or loop it stands in too", async () => {
    const log = { id: "log", type: "wait", for: "1 minute" };
    const quiet = { warns: undefined, branch: true };
    const goesOn = {
      warns:
        "The workflow continues even if it isn't approved.Branch on the answer",
      branch: true,
    };
    await shown(null);

    expect({
      last: await approvalSays([approval], "/steps/0"),
      lastInBranch: await approvalSays(
        [branchHolding([approval])],
        "/steps/0/then/0"
      ),
      pastBranch: await approvalSays(
        [branchHolding([approval]), log],
        "/steps/0/then/0"
      ),
      pastBoth: await approvalSays(
        [loopHolding([branchHolding([approval])]), log],
        "/steps/0/do/0/then/0"
      ),
      // The result only passes the answer on: what runs outside still does.
      onlyData: await approvalSays(
        [branchHolding([approval]), log],
        "/steps/0/then/0",
        ["the workflow's result"],
        { $expr: "approve?.approved" }
      ),
      ruledOutside: await approvalSays(
        [
          branchHolding([approval]),
          { ...log, if: { $expr: "approve?.approved === true" } },
        ],
        "/steps/0/then/0",
        ["Log"]
      ),
      several: await approvalSays(
        [approval, log, { ...log, id: "again" }],
        "/steps/0"
      ),
      // They can't wait for a yes: what they give is read whatever is answered.
      readOutside: await approvalSays(
        [approval, mail("sendIt")],
        "/steps/0",
        [],
        { $expr: "sendIt.id" }
      ),
      severalReadOutside: await approvalSays(
        [approval, mail("sendIt"), log],
        "/steps/0",
        [],
        { $expr: "sendIt.id" }
      ),
    }).toStrictEqual({
      last: quiet,
      lastInBranch: quiet,
      pastBranch: goesOn,
      pastBoth: goesOn,
      onlyData: goesOn,
      ruledOutside: { warns: undefined, branch: false },
      several: {
        warns:
          "2 later steps run even if it isn't approved.Run only after a yes",
        branch: false,
      },
      readOutside: {
        warns:
          "“Send it” runs even if it isn't approved.Running later steps only after a yes could leave the workflow's result without data.Branch on the answer",
        branch: true,
      },
      severalReadOutside: {
        warns:
          "2 later steps run even if it isn't approved.Running later steps only after a yes could leave the workflow's result without data.Branch on the answer",
        branch: true,
      },
    });
  });

  it("says in one line what runs after an empty Yes and No alike, however many", async () => {
    await shown(null);

    expect([
      await branchSays(0),
      await branchSays(1),
      await branchSays(3),
    ]).toStrictEqual([
      undefined,
      "“Is it 0?” runs after both Yes and No.Run only on Yes",
      "3 later steps run after both Yes and No.Run only on Yes",
    ]);
  });

  it("adds the branch that makes an answer matter after what is typed is saved", async () => {
    const saved: Record<string, unknown>[] = [];
    const branched: unknown[] = [];
    await shown(
      <Harness
        initial={withStep(approval)}
        onBranch={(title) => {
          branched.push([title, saved.at(-1)]);
        }}
        saved={saved}
        task={taskOf("approve", "decide", 3)}
      />
    );
    // What is typed is saved first, then branched.
    await typeInto(textbox("Question"), "Can we send it?");
    await press("Branch on the answer");

    expect({ branched, saved }).toStrictEqual({
      branched: [["Is it approved?", { prompt: "Can we send it?" }]],
      saved: [{ prompt: "Can we send it?" }],
    });
  });

  it("tells no reply from a refusal as asked, by keyboard, only where none may come, and once, and says where each answer goes", async () => {
    const asked: unknown[] = [];
    /** The answers each approval opened says change nothing yet. */
    const same: (string | undefined)[] = [];
    /** Where each says its answers go: its row as it reads, and what it holds. */
    const ways: unknown[] = [];
    const timed = { ...approval, timeout: "1 day" };
    const open = async (initial: string) => {
      await draw(
        <I18nProvider i18n={i18n}>
          <Harness
            initial={initial}
            key={initial}
            onBranch={(title, noReply) => {
              asked.push([title, noReply]);
            }}
            onPartNoReply={(title) => {
              asked.push(title);
            }}
            saved={[]}
            task={taskOf("approve", "decide", 3)}
          />
        </I18nProvider>
      );
      same.push(
        /continues the same way whether it's (?<answers>.+?)\./u.exec(
          document.body.textContent
        )?.groups?.answers
      );
      const row = [
        ...document.querySelectorAll("[data-slot='panel-row']"),
      ].find(({ textContent }) => textContent.startsWith("What happens next"));
      ways.push(
        row && [
          row.querySelector("button")?.textContent,
          ...[...row.querySelectorAll("li")].map(
            ({ textContent }) => textContent
          ),
        ]
      );
      return ["Branch on the answer", "Separate no reply from declined"].filter(
        hasButton
      );
    };
    const apart = "Approved · Declined · No reply";
    await shown(null);
    const untimed = await open(withStep(approval));
    // None can stay out: there is nothing to choose.
    await press("Branch on the answer");
    const fresh = await open(withStep(timed));
    await press("Branch on the answer");
    await pick(apart);
    const two = branchOnAnswer(withStep(timed), "approve", "Is it approved?");
    const split = documentOf(two.source);
    const filled = {
      ...split,
      steps: (Array.isArray(split.steps) ? split.steps : []).map(
        (each: Record<string, unknown>) =>
          each.id === two.id
            ? // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
              { ...each, then: [mail("pay")], else: [mail("tell")] }
            : each
      ),
    };
    const branched = await open(JSON.stringify(filled));
    await press("Separate no reply from declined");
    const three = partNoReply(
      JSON.stringify(filled),
      "approve",
      "No reply in time?"
    );

    expect({
      offered: [untimed, fresh, branched, await open(three.source)],
      asked,
      same,
      ways,
    }).toStrictEqual({
      offered: [
        ["Branch on the answer"],
        ["Branch on the answer"],
        ["Separate no reply from declined"],
        [],
      ],
      asked: [
        ["Is it approved?", undefined],
        ["Is it approved?", "No reply in time?"],
        "No reply in time?",
      ],
      // Only while nothing acts on the answer.
      same: [
        "approved or declined",
        "approved, declined or not answered in time",
        undefined,
        undefined,
      ],
      ways: [
        undefined,
        undefined,
        ["What happens next2 paths", "ApprovedPay", "Declined or no replyTell"],
        [
          "What happens next3 paths",
          "ApprovedPay",
          "DeclinedTell",
          "No replyNo extra steps",
        ],
      ],
    });
  });

  it("says of each answer only the steps it really comes to: none past one that ends the run, what follows a branch on no reply for both", async () => {
    const stop = {
      id: "refuse",
      type: "raise",
      error: { code: "invoice.refused", message: "Refused." },
    };
    const timed = { ...approval, timeout: "1 day" };
    const split = documentOf(
      partNoReply(
        branchOnAnswer(withStep(timed), "approve", "Is it approved?").source,
        "approve",
        "No reply in time?"
      ).source
    );
    const steps = (Array.isArray(split.steps) ? split.steps : []).map(
      (each: Record<string, unknown>) => {
        if (each.id !== "approved" || !Array.isArray(each.else)) {
          return each;
        }
        const ways: unknown[] = each.else;
        return {
          ...each,
          else: [
            ...ways.map((way) => ({
              ...(isRecord(way) ? way : {}),
              else: [stop],
            })),
            mail("remind"),
          ],
        };
      }
    );
    await shown(
      <Harness
        initial={JSON.stringify({ ...split, steps: [...steps, mail("log")] })}
        saved={[]}
        task={taskOf("approve", "decide", 3)}
      />
    );

    expect(
      [
        ...document.querySelectorAll("[data-slot='panel-row']:first-child li"),
      ].map(({ textContent }) => textContent)
    ).toStrictEqual([
      "ApprovedNo extra steps",
      "DeclinedRefuse",
      "No replyRemind",
    ]);
  });

  it("offers no second branch where a step reads the answer already, and none without what is typed when that couldn't be saved", async () => {
    const branched: string[] = [];
    const page = (readers: readonly string[]) => (
      <Harness
        initial={withStep(approval)}
        key={readers.length}
        onBranch={(title) => {
          branched.push(title);
        }}
        readers={readers}
        refuses={() => true}
        saved={[]}
        task={taskOf("approve", "decide", 3)}
      />
    );
    await shown(page(["Is it approved?"]));
    const offered = hasButton("Branch on the answer");
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{page([])}</I18nProvider>);
    });
    await typeInto(textbox("Question"), "Can we send it?");
    await press("Branch on the answer");

    expect({
      offered,
      branched,
      typed: textbox("Question")?.value,
    }).toStrictEqual({
      offered: false,
      branched: [],
      typed: "Can we send it?",
    });
  });

  it("edits the fields an Ask AI step answers in, each change saved as its compact descriptor and one added there to be named, and says why two of one name don't save", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness saved={saved} task={taskOf("summarize", "generate", 0)} />
    );
    await typeInto(named("Field name")[0], "summary");
    await leave(named("Field name")[0]);
    await choose("Kind of Urgent", "array");
    const focused: (string | null | undefined)[] = [];
    await press("Add field");
    const added = document.activeElement;
    // All of it marked, so the first key typed replaces it.
    focused.push(
      added instanceof HTMLInputElement && added === named("Field name")[2]
        ? added.value.slice(added.selectionStart ?? 0, added.selectionEnd ?? 0)
        : added?.textContent
    );
    await act$(() => {
      const out = document.querySelector<HTMLButtonElement>(
        "button[aria-label='Remove Summary']"
      );
      out?.focus();
      out?.click();
    });
    focused.push(document.activeElement?.textContent);
    await typeInto(named("Field name")[1], "urgent");
    await leave(named("Field name")[1]);
    const panel = document.querySelector("[aria-label='Step']")?.textContent;

    expect({
      focused,
      saved: saved.map((fields) => fields.returns),
      said: panel?.includes(
        "Two fields are named urgent: give each a name of its own."
      ),
    }).toStrictEqual({
      // There to be typed over; and among them still with one taken out.
      focused: ["Field", "Add field"],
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
    });
  });

  it("asks a Soul: another at a pick, whom to write to and what in words or data, and what is still needed by name", async () => {
    const [ada, max] = [soul(1, "Ada"), soul(2, "Max")];
    const saved: Record<string, unknown>[] = [];
    const asked: string[] = [];
    const actions: ActionSource = {
      seen: () => null,
      soulsSeen: () => null,
      list: async () => await Promise.reject(new Error("Not asked here")),
      souls: async () => await Promise.resolve([ada, max]),
      functions: async () => await Promise.reject(new Error("Not asked here")),
      prepare: async () => await Promise.reject(new Error("Not asked here")),
      input: async () => await Promise.reject(new Error("Not asked here")),
    };
    const page = (key: string, args?: unknown) => (
      <I18nProvider i18n={i18n}>
        <ActionsProvider value={actions}>
          <Harness
            key={key}
            initial={asking(ada, args)}
            onSoul={({ name }) => {
              asked.push(name);
            }}
            saved={saved}
            soulRefused={key === "refused"}
            task={taskOf("draft", "call", 3)}
          />
        </ActionsProvider>
      </I18nProvider>
    );
    await shown(null);
    await draw(page("there"));
    const chosen = document.querySelector("[role='combobox']")?.textContent;
    const first = needs();
    await typeInto(textbox("To"), "ben at acme");
    await leave(textbox("To"));
    const noAddress = { said: panelErrors(), saved: saved.length };
    await typeInto(textbox("To"), "ben@acme.test ");
    await leave(textbox("To"));
    await typeInto(textbox("Subject"), "Your order");
    await leave(textbox("Subject"));
    const filled = needs();
    await typeInto(textbox("Subject"), " ");
    await leave(textbox("Subject"));
    await act$(() => {
      document.querySelector<HTMLElement>("[role='combobox']")?.click();
    });
    await pick("Max");
    // Core found it takes no work now, though the list still has it.
    await draw(page("refused"));
    const refused = panelErrors();
    // Saved wrong already, by the chat say, it says so before it is touched.
    await draw(page("wrong", { to: "ben at acme" }));
    const savedWrong = panelErrors();
    // Given all it takes by one formula: who is asked still shows, and a
    // Soul nobody can name is never called by what its workflow calls it.
    await draw(page("formula", { $expr: "args" }));
    const formula = {
      chosen: document.querySelector("[role='combobox']")?.textContent,
      unnamed: document.body.textContent.includes("A Soul · Writes a draft"),
    };

    expect({
      formula,
      chosen,
      first,
      filled,
      asked,
      saved,
      noAddress,
      savedWrong,
      refused,
    }).toStrictEqual({
      formula: { chosen: "Ada", unnamed: true },
      chosen: "Ada",
      first: "Still needed before it can run: To and Subject",
      filled: undefined,
      asked: ["Max"],
      noAddress: {
        said: ["Not saved yet", "This email address isn’t complete yet."],
        saved: 0,
      },
      savedWrong: ["This email address isn’t complete yet."],
      refused: ["This Soul doesn't take work now. Choose another."],
      saved: [
        { args: { task: { $expr: "args.customer" }, to: "ben@acme.test" } },
        {
          args: {
            task: { $expr: "args.customer" },
            to: "ben@acme.test",
            subject: "Your order",
          },
        },
        { args: { task: { $expr: "args.customer" }, to: "ben@acme.test" } },
      ],
    });
  });

  it("says what a Brain search with no question comes to until it has one, words or data, and still saves it as it is", async () => {
    const words = "Without a question, this step searches for nothing.";
    const said = () => document.body.textContent.includes(words);
    const saved: Record<string, unknown>[] = [];
    const budget = { tokens: 1500 };
    const open = (args: unknown) => (
      <I18nProvider i18n={i18n}>
        <Harness
          initial={search(args)}
          key={JSON.stringify(args)}
          saved={saved}
          task={taskOf("recall", "call", 3)}
        />
      </I18nProvider>
    );
    await shown(null);
    await draw(open({ question: "", budget }));
    const added = said();
    await typeInto(textbox("What to look for"), "What is covered?");
    const typed = said();
    await leave(textbox("What to look for"));
    await typeInto(textbox("What to look for"), "  ");
    await leave(textbox("What to look for"));
    const spaces = said();
    await draw(open({ question: { $expr: "args.customer" }, budget }));
    const data = said();
    // Worked out as a whole: nothing is written into it as a question.
    await draw(open({ $expr: "summarize" }));

    expect({
      added,
      typed,
      spaces,
      data,
      whole: [said(), textbox("What to look for")],
      saved,
    }).toStrictEqual({
      added: true,
      typed: false,
      spaces: true,
      data: false,
      whole: [false, undefined],
      saved: [
        { args: { question: "What is covered?", budget } },
        { args: { question: "  ", budget } },
      ],
    });
  });

  it("marks the very row that keeps answers, or what a run starts with, from being saved, and says why under it", async () => {
    const saved: unknown[] = [];
    const page = (
      <TriggerInspector
        onClose={() => {}}
        onSave={async (args) => {
          saved.push(args);
          return await Promise.resolve(true);
        }}
        source={JSON.stringify({
          args: objectOf({
            customer: { kind: "string" },
            region: { kind: "string" },
            size: { kind: "string" },
          }),
        })}
        trigger={null}
      />
    );
    await shown(page);
    const before = marked();
    await typeInto(named("Field name")[1], "customer");
    await leave(named("Field name")[1]);
    const twice = marked();
    await typeInto(named("Field name")[1], "");
    const typing = marked()[1]?.[0];
    await leave(named("Field name")[1]);
    await choose("Kind of Size", "enum");
    const both = marked();

    expect({ before, twice, typing, both, saved }).toStrictEqual({
      before: [
        [[], undefined],
        [[], undefined],
        [[], undefined],
      ],
      twice: [
        [[], undefined],
        [
          ["Field name"],
          "Two fields are named customer: give each a name of its own.",
        ],
        [[], undefined],
      ],
      typing: [],
      both: [
        [[], undefined],
        [["Field name"], "Give each field a name."],
        [["Choices of Size"], "Give Size at least one choice."],
      ],
      saved: [],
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
        "Other steps read UrgentSaving leaves Check broken until it's changed.Save anywayKeep the old names",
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

    expect({
      fields: named("Field name").length,
      shape: document
        .querySelector("[aria-label='Step'] ul")
        ?.textContent.includes("Text"),
    }).toStrictEqual({
      fields: 0,
      shape: true,
    });
  });

  it("names an answer in words, keeps its own name until it is another, and tells two that read alike apart", async () => {
    const saved: Record<string, unknown>[] = [];
    const answer = (returns: unknown) => (
      <I18nProvider i18n={i18n}>
        <Harness
          initial={updateStep(workflow, "/steps/0", { returns })}
          key={JSON.stringify(returns)}
          saved={saved}
          task={taskOf("summarize", "generate", 0)}
        />
      </I18nProvider>
    );
    const shownAs = () => named("Field name").map((each) => each.value);
    await shown(null);
    await draw(answer(objectOf({ nextStep: { kind: "string" } })));
    const words = shownAs();
    // Typed over and back again: the same name, so nothing to save.
    await typeInto(named("Field name")[0], "Next");
    const typing = shownAs();
    await typeInto(named("Field name")[0], "Next step");
    await leave(named("Field name")[0]);
    const back = saved.length;
    await typeInto(named("Field name")[0], "Follow-up");
    await leave(named("Field name")[0]);
    await draw(
      answer(
        objectOf({
          nextStep: { kind: "string" },
          next_step: { kind: "string" },
        })
      )
    );

    expect({ words, typing, back, saved, alike: shownAs() }).toStrictEqual({
      words: ["Next step"],
      typing: ["Next"],
      back: 0,
      saved: [{ returns: objectOf({ "Follow-up": { kind: "string" } }) }],
      alike: ["nextStep", "next_step"],
    });
  });

  it("adds a person, a date and time and a list of details to what starts it, each as the format has it, and keeps the rest of one Grasp wrote", async () => {
    const kept = {
      due: { kind: "string", datetime: true },
      parts: {
        kind: "array",
        min: 1,
        optional: true,
        item: {
          kind: "object",
          nullable: true,
          fields: {
            sku: { kind: "string", max: 9 },
            tags: { kind: "array", item: { kind: "number" } },
          },
        },
      },
      extra: { kind: "record", value: { kind: "string" } },
    };
    const saved: unknown[] = [];
    await shown(
      <Start
        initial={objectOf({
          boss: { kind: "string", optional: true },
          ...kept,
        })}
        saved={saved}
      />
    );
    const kinds = [kindsOf("Boss"), kindsOf("SKU"), kindsOf("Tags")];
    await choose("Kind of Boss", "person");
    await choose("Kind of Due", "timestamp");
    await press("Remove Extra");
    await pressLast("Add field");
    await choose("Kind of Field", "details");
    const lines = document.querySelector(
      "fieldset[aria-label='Details of Field']"
    );
    const alone = lines?.querySelector("button[aria-label^='Remove']");
    await act$(() => {
      [...(lines?.querySelectorAll("button") ?? [])].at(-1)?.click();
    });
    await typeInto(named("Field name").at(-1), "amount");
    await leave(named("Field name").at(-1));
    await choose("Kind of Amount", "number");

    expect({
      kinds,
      alone,
      passes: checkWorkflow({
        $schema: "https://joingrasp.app/schemas/workflow.v1.json",
        args: saved.at(-1),
        steps: [],
      }).ok,
      last: saved.at(-1),
    }).toStrictEqual({
      kinds: [
        [
          "Text",
          "Number",
          "Yes or no",
          "One of a set",
          "Person",
          "Date and time",
          "File",
          "List",
          "List of details",
        ],
        [
          "Text",
          "Number",
          "Yes or no",
          "One of a set",
          "Person",
          "Date and time",
        ],
        [
          "Text",
          "Number",
          "Yes or no",
          "One of a set",
          "Person",
          "Date and time",
          "List",
        ],
      ],
      alone: null,
      passes: true,
      last: objectOf({
        // Always given: only then may they be asked to decide.
        boss: { kind: "person" },
        due: { kind: "timestamp" },
        parts: kept.parts,
        field: {
          kind: "array",
          item: objectOf({
            field: { kind: "string" },
            amount: { kind: "number" },
          }),
        },
      }),
    });
  });

  it("keeps two details of one name from being saved, says so at the later one, and loses nothing typed", async () => {
    const lines = {
      kind: "array",
      item: objectOf({
        text: { kind: "string" },
        amount: { kind: "number" },
      }),
    };
    const saved: unknown[] = [];
    await shown(<Start initial={objectOf({ lines })} saved={saved} />);
    await typeInto(named("Field name")[2], "text");
    await leave(named("Field name")[2]);
    const twice = {
      saved: saved.length,
      said: document.querySelector("fieldset li:last-child [role='alert']")
        ?.textContent,
    };
    await typeInto(named("Field name")[2], "total");
    await leave(named("Field name")[2]);

    expect({ twice, saved }).toStrictEqual({
      twice: {
        saved: 0,
        said: "Two fields are named text: give each a name of its own.",
      },
      saved: [
        objectOf({
          lines: {
            kind: "array",
            item: objectOf({
              text: { kind: "string" },
              total: { kind: "number" },
            }),
          },
        }),
      ],
    });
  });

  it("answers an Ask AI step in none of the kinds only a start has, and keeps a list of details it has", async () => {
    const lines = {
      kind: "array",
      item: objectOf({ sku: { kind: "string" } }),
    };
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withStep({
          id: "read",
          type: "generate",
          instructions: "Read it",
          input: {},
          returns: objectOf({ lines, name: { kind: "string" } }),
        })}
        saved={saved}
        task={taskOf("read", "generate", 3)}
      />
    );
    const offered = kindsOf("Lines");
    await choose("Kind of Name", "number");

    expect({
      offered,
      details: document.querySelector("fieldset[aria-label^='Details']"),
      saved,
    }).toStrictEqual({
      offered: ["Text", "Number", "Yes or no", "One of a set", "List"],
      details: null,
      saved: [{ returns: objectOf({ lines, name: { kind: "number" } }) }],
    });
  });

  it("reads what a start gives: a loop's steps its list's details, a wait its date, an approval its person", async () => {
    const args = objectOf({
      approver: { kind: "person" },
      due: { kind: "timestamp" },
      lines: {
        kind: "array",
        item: objectOf({
          description: { kind: "string" },
          amount: { kind: "number" },
        }),
      },
    });
    const saved: Record<string, unknown>[] = [];
    const open = (steps: unknown[], pointer: string, kind: string) => (
      <I18nProvider i18n={i18n}>
        <Harness
          initial={JSON.stringify({
            $schema: "https://joingrasp.app/schemas/workflow.v1.json",
            args,
            bindings: {
              decisions: { approval: { contract: "grasp/approval" } },
            },
            steps,
          })}
          key={kind}
          saved={saved}
          task={{ ...taskOf("it", kind, 0), pointer }}
        />
      </I18nProvider>
    );
    await shown(null);
    await draw(
      open(
        [
          {
            id: "each",
            type: "forEach",
            items: { $expr: "args.lines" },
            do: [
              {
                id: "it",
                type: "if",
                condition: { $expr: "item.amount > 100" },
                // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
                then: [],
                else: [],
              },
            ],
          },
        ],
        "/steps/0/do/0",
        "if"
      )
    );
    await press("Add rule");
    const inLoop = options();
    await draw(
      open([{ id: "it", type: "wait", for: "1 day" }], "/steps/0", "wait")
    );
    await choose("How it waits", "until");
    const asks = {
      ...approval,
      id: "it",
      recipients: { $expr: "[args.approver]" },
    };
    await draw(open([asks], "/steps/0", "decide"));
    const asked = people();
    const waited = saved.at(-1);

    expect({ inLoop, waited, asked, saves: saved.length }).toStrictEqual({
      inLoop: ["Approver", "Due", "Lines", "Description", "Amount", "The item"],
      waited: { for: undefined, until: { $expr: "args.due" } },
      asked: ["Approver · Trigger"],
      // Opened, the formula that lists them stays as it was written.
      saves: 1,
    });
  });

  it("keeps a value from the loop body and clears the option when its last field goes", async () => {
    const saved: Record<string, unknown>[] = [];
    const loop = loopHolding([
      { id: "extract", type: "value", value: { total: 5 } },
    ]);
    await shown(
      <Harness
        initial={withFirst(loop)}
        saved={saved}
        task={taskOf("each", "forEach", 0)}
      />
    );
    await openMore();
    await press("Add a value");
    await pick("Total");
    await press("Remove Total");
    expect(saved).toStrictEqual([
      { collect: { total: { $expr: "extract.total" } } },
      { collect: undefined },
    ]);
    expect(checked(saved)).toStrictEqual([]);
  });

  it("shows the item and its step in unsaved words when the collection changes elsewhere", async () => {
    const saved: Record<string, unknown>[] = [];
    const loop = loopHolding([
      { id: "extract", type: "value", value: { total: 5 } },
    ]);
    const initial = withFirst({ ...loop, collect: { note: "Invoice" } });
    const page = (external?: string) => (
      <I18nProvider i18n={i18n}>
        <Harness
          external={external}
          initial={initial}
          saved={saved}
          task={taskOf("each", "forEach", 0)}
        />
      </I18nProvider>
    );
    await shown(null);
    await draw(page());
    await openMore();
    await typeInto(textbox("Note"), "Invoice {The item} costs {Total}");
    await draw(page(withFirst({ ...loop, collect: { note: "Receipt" } })));
    expect(document.body.textContent).toContain(
      "You typed “Invoice {The item} costs {Total}”."
    );
  });

  it("asks before changing the fields of a list read by another step", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({
          ...loopHolding([]),
          collect: { total: 5, note: "Hi" },
        })}
        readers={["Large"]}
        saved={saved}
        task={taskOf("each", "forEach", 0)}
      />
    );
    await openMore();
    await press("Remove Total");
    expect(document.body.textContent).toContain(
      "Changing the fields in this list may affect Large."
    );
    await press("Keep the list");
    expect(saved).toStrictEqual([]);
    await press("Remove Note");
    await press("Save anyway");
    expect(saved).toStrictEqual([{ collect: { total: 5 } }]);
  });

  it.each([
    { before: { total: 5 }, after: { $expr: "item" } },
    { before: { $expr: "item" }, after: { total: 5 } },
    { before: { total: 5 }, after: { cost: 5 } },
  ])(
    "asks before changing collected items from $before to $after",
    async ({ before, after }) => {
      const saved: Record<string, unknown>[] = [];
      await shown(
        <Harness
          initial={withFirst({ ...loopHolding([]), collect: before })}
          readers={["Large"]}
          saved={saved}
          task={taskOf("each", "forEach", 0)}
        />
      );
      const label = "Keep from each item";
      await showFormula(label);
      const formula = fieldOf(label);
      await typeInto(formula, JSON.stringify(after));
      await leave(formula);
      expect(saved).toStrictEqual([]);
      await press("Save anyway");
      expect(saved).toStrictEqual([{ collect: after }]);
    }
  );

  it("clears optional cursor values and confirms removal of a repeated list", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({
          id: "pages",
          type: "repeat",
          initial: 0,
          do: [{ id: "page", type: "value", value: { done: true } }],
          until: { $expr: "page.done" },
          next: { $expr: "current + 1" },
          collect: { $expr: "current" },
        })}
        readers={["Large"]}
        saved={saved}
        task={taskOf("pages", "repeat", 0)}
      />
    );
    expect(document.body.textContent).toContain("Stop repeating when");
    await openMore();
    await press("Remove starting value");
    await press("Remove next value");
    await press("Stop keeping values");
    expect(saved).toStrictEqual([{ initial: undefined }, { next: undefined }]);
    await press("Save anyway");
    expect(saved.at(-1)).toStrictEqual({ collect: undefined });
  });

  it("warns before removing a list read by another step", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({ ...loopHolding([]), collect: { $expr: "item" } })}
        readers={["Large"]}
        saved={saved}
        task={taskOf("each", "forEach", 0)}
      />
    );
    expect(rows()).toContainEqual(["More optionsKeeps a list", "false"]);
    await openMore();
    await press("Stop keeping values");
    await press("Keep the list");
    expect(saved).toStrictEqual([]);
    await press("Stop keeping values");
    await press("Save anyway");
    expect(saved).toStrictEqual([{ collect: undefined }]);
  });

  it("works out a value from picks and typed numbers, which a later rule asks about as the number it is", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({ id: "prices", type: "value", value: {} })}
        saved={saved}
        task={taskOf("prices", "value", 0)}
      />
    );
    await press("Add a value");
    await pick("Calculation");
    await press("What is done with amount 2: plus");
    await pick("times");
    await typeInto(textbox("Amount 2"), "1.21");
    await leave(textbox("Amount 2"));
    await press("Rounding: Not rounded");
    await pick("Rounded to 2 decimals");
    const last = drafts.at(-1) ?? "";
    await draw(
      <I18nProvider i18n={i18n}>
        <Harness
          initial={last}
          key="after"
          saved={saved}
          task={taskOf("large", "if", 1)}
        />
      </I18nProvider>
    );
    await press("Add rule");
    await pick("Calculation");

    expect({
      saved,
      passes: checkWorkflow(documentOf(drafts.at(-1) ?? "")).ok,
    }).toStrictEqual({
      saved: [
        { value: { calculation: { $expr: "args.amount + 0" } } },
        { value: { calculation: { $expr: "args.amount * 1" } } },
        { value: { calculation: { $expr: "args.amount * 1.21" } } },
        {
          value: {
            calculation: { $expr: "+(args.amount * 1.21).toFixed(2)" },
          },
        },
        { condition: { $expr: "prices.calculation > 0" } },
      ],
      passes: true,
    });
  });

  it("asks before a value later steps read goes", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        fieldReaders={(field) => (field === "total" ? ["Large"] : [])}
        initial={withFirst({
          id: "prices",
          type: "value",
          value: { total: 5, note: "Hi" },
        })}
        saved={saved}
        task={taskOf("prices", "value", 0)}
      />
    );
    await press("Remove Note");
    await press("Remove Total");
    const asked = document.body.textContent.includes("Other steps read Total");
    await press("Keep the old names");

    expect({ asked, saved, kept: hasButton("Save anyway") }).toStrictEqual({
      asked: true,
      saved: [{ value: { total: 5 } }],
      kept: false,
    });
  });

  it("fills in what an early finish gives back, by the names End has, and says what is still to choose", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={withFirst({
          id: "finish",
          type: "end",
          if: { $expr: "args.amount > 5" },
          result: {},
        })}
        saved={saved}
        task={taskOf("finish", "end", 0)}
      />
    );
    const needed = "Still needed before it can run: Paid.";
    const before = document.body.textContent.includes(needed);
    await press("Paid: Empty");
    await pick("Amount");

    expect({
      before,
      after: document.body.textContent.includes(needed),
      saved,
      renames: buttonNamed("Name of Paid"),
      passes: checkWorkflow(documentOf(drafts.at(-1) ?? "")).ok,
    }).toStrictEqual({
      before: true,
      after: false,
      saved: [{ result: { paid: { $expr: "args.amount" } } }],
      renames: undefined,
      passes: true,
    });
  });

  it("returns nothing at a Finish step until Return data, which opens its fields with a first to name, and Done shows each with its value", async () => {
    const ends: EndFields[] = [];
    const {
      returns: _returns,
      result: _result,
      ...draft
    } = documentOf(withFirst({ id: "finish", type: "end" }));
    await shown(
      <Harness
        ends={ends}
        initial={JSON.stringify(draft)}
        saved={[]}
        task={taskOf("finish", "end", 0)}
      />
    );
    const calm = document.body.textContent.includes(
      "This step finishes the workflow without returning data."
    );
    await press("Return data");
    const typing = document.activeElement === textbox("Field name");
    await typeInto(textbox("Field name"), "summary");
    await leave(textbox("Field name"));
    await press("Done");

    expect({
      calm,
      typing,
      ends,
      finish: stepRecordAt(drafts.at(-1) ?? "", "/steps/0")?.result,
      values: [hasButton("Edit fields"), textbox("Summary")?.value],
      passes: checkWorkflow(documentOf(drafts.at(-1) ?? "")).ok,
    }).toStrictEqual({
      calm: true,
      typing: true,
      ends: [
        {
          returns: objectOf({ field: { kind: "string" } }),
          result: { field: "" },
        },
        {
          returns: objectOf({ summary: { kind: "string" } }),
          result: { summary: "" },
        },
      ],
      finish: { summary: "" },
      values: [true, ""],
      passes: true,
    });
  });

  it("edits the fields a Finish step returns in place, says every Finish step shares them, and returns nothing once none are left", async () => {
    const ends: EndFields[] = [];
    const finish = { id: "finish", type: "end", result: { paid: 1 } };
    const { steps: _steps, ...rest } = documentOf(withFirst(finish));
    const initial = JSON.stringify({
      ...rest,
      steps: [
        {
          id: "large",
          type: "if",
          condition: { $expr: "true" },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [finish],
          else: [{ ...finish, id: "small", result: { paid: 2 } }],
        },
      ],
    });
    await shown(
      <Harness
        ends={ends}
        initial={initial}
        saved={[]}
        task={{ ...taskOf("finish", "end", 0), pointer: "/steps/0/then/0" }}
      />
    );
    await press("Edit fields");
    const shared = document.body.textContent.includes(
      "Shared across all 2 Finish steps."
    );
    await typeInto(textbox("Field name"), "total");
    await leave(textbox("Field name"));
    const renamed = documentOf(drafts.at(-1) ?? "");
    await press("Remove Total");
    await press("Done");

    expect({
      shared,
      ends,
      renamed: [renamed.returns, renamed.result],
      none: documentOf(drafts.at(-1) ?? "").returns,
      calm: document.body.textContent.includes(
        "This step finishes the workflow without returning data."
      ),
    }).toStrictEqual({
      shared: true,
      ends: [
        {
          returns: objectOf({ total: { kind: "number" } }),
          result: { total: { $expr: "args.amount" } },
        },
        { returns: undefined, result: undefined },
      ],
      renamed: [
        objectOf({ total: { kind: "number" } }),
        { total: { $expr: "args.amount" } },
      ],
      none: undefined,
      calm: true,
    });
  });

  it("returns nothing from a Finish step's menu where the workflow returns one value, through what is typed there though that isn't JSON", async () => {
    const ends: EndFields[] = [];
    const finish = { id: "finish", type: "end", result: "Early" };
    await shown(
      <Harness
        ends={ends}
        initial={JSON.stringify({
          ...documentOf(withFirst(finish)),
          returns: { kind: "string" },
          result: "Done",
        })}
        saved={[]}
        task={taskOf("finish", "end", 0)}
      />
    );
    await showFormula("What it returns");
    const formula =
      document.querySelector<HTMLTextAreaElement>(
        "[aria-label='Step'] textarea"
      ) ?? undefined;
    await typeInto(formula, '"Early');
    await leave(formula);
    const invalid = document.body.textContent.includes(
      "This isn't valid JSON."
    );
    await press("More actions");
    await pick("Return nothing");
    const after = documentOf(drafts.at(-1) ?? "");

    expect({
      invalid,
      ends,
      after: [after.returns, after.result],
      finish: stepRecordAt(drafts.at(-1) ?? "", "/steps/0"),
      calm: document.body.textContent.includes(
        "This step finishes the workflow without returning data."
      ),
      passes: checkWorkflow(after).ok,
    }).toStrictEqual({
      invalid: true,
      ends: [{ returns: undefined, result: undefined }],
      after: [undefined, undefined],
      finish: { id: "finish", type: "end" },
      calm: true,
      passes: true,
    });
  });

  it("leaves out what an early finish isn't given, text left blank too, and keeps a nothing someone chose", async () => {
    const saved: Record<string, unknown>[] = [];
    await shown(
      <Harness
        initial={JSON.stringify({
          ...documentOf(withFirst({ id: "finish", type: "end", result: {} })),
          returns: objectOf({
            note: { kind: "string" },
            reason: { kind: "string", nullable: true },
          }),
          result: { note: "Done", reason: null },
        })}
        saved={saved}
        task={taskOf("finish", "end", 0)}
      />
    );
    // One line each, as a short value is, with Leave empty on its name's line.
    const lines = textbox("Note")?.getAttribute("rows");
    const leaves = buttonNamed("Leave Reason empty");
    const besideName = [...document.querySelectorAll("span")]
      .find(({ textContent }) => textContent === "Reason")
      ?.parentElement?.contains(leaves ?? null);
    await typeInto(textbox("Note"), "Small");
    await leave(textbox("Note"));
    await press("Leave Reason empty");
    await typeInto(textbox("Note"), "");
    await leave(textbox("Note"));

    expect({
      lines,
      besideName,
      saved,
      needed: document.body.textContent.includes(
        "Still needed before it can run: Note."
      ),
    }).toStrictEqual({
      lines: "1",
      besideName: true,
      saved: [
        { result: { note: "Small" } },
        { result: { note: "Small", reason: null } },
        { result: { reason: null } },
      ],
      needed: true,
    });
  });

  it("names a list an early finish gives back, as any value it gives, its items under that name", async () => {
    await shown(
      <Harness
        initial={JSON.stringify({
          ...documentOf(
            withFirst({
              id: "finish",
              type: "end",
              result: { tags: ["urgent", "billing"] },
            })
          ),
          returns: objectOf({
            tags: { kind: "array", item: { kind: "string" }, optional: true },
          }),
        })}
        saved={[]}
        task={taskOf("finish", "end", 0)}
      />
    );
    const leaves = buttonNamed("Leave Tags empty");
    const name = [...document.querySelectorAll("span")].find(
      ({ textContent }) => textContent === "Tags"
    );

    expect({
      besideName: name?.parentElement?.contains(leaves ?? null),
      items: ["Tags 1", "Tags 2"].map((label) => textbox(label)?.value),
    }).toStrictEqual({
      besideName: true,
      items: ["urgent", "billing"],
    });
  });

  it("says at the End how many fields it returns, that it returns a value, or that it finishes", async () => {
    const text = { kind: "string" };
    await shown(null);

    expect({
      two: await endSays(objectOf({ supplier: text, totalAmount: text })),
      many: await endSays(objectOf({ supplier: text, a: text, b: text })),
      unnamed: await endSays(objectOf({})),
      list: await endSays({ kind: "array", item: text }),
      unknown: await endSays({ kind: "json" }),
      nothing: await endSays(),
    }).toStrictEqual({
      two: "Returns 2 fields",
      many: "Returns 3 fields",
      unnamed: "Returns 0 fields",
      list: "Returns a value",
      unknown: "Returns a value",
      nothing: "Workflow finishes",
    });
  });

  it("builds what starts it and its End alike: the End returns nothing until Return data, then the fields named in place", async () => {
    const ended: EndFields[] = [];
    const {
      returns: _returns,
      result: _result,
      ...draft
    } = documentOf(workflow);
    await shown(
      <>
        <TriggerInspector onClose={() => {}} source={workflow} trigger={null} />
        <End ended={ended} initial={JSON.stringify(draft)} />
      </>
    );
    const starts = document.querySelector(
      "[aria-label='What starts it']"
    )?.textContent;
    const calm = document.body.textContent.includes(
      "The workflow finishes here without returning data."
    );
    await press("Return data");
    await typeInto(textbox("Field name"), "brief");
    await leave(textbox("Field name"));

    expect({
      starts: starts?.includes("Information it starts withCustomer"),
      calm,
      ended,
    }).toStrictEqual({
      starts: true,
      calm: true,
      ended: [
        {
          returns: objectOf({ field: { kind: "string" } }),
          result: { field: "" },
        },
        {
          returns: objectOf({ brief: { kind: "string" } }),
          result: { brief: "" },
        },
      ],
    });
  });

  it("closes Edit fields by Done pressed as a name is left, while that save is on its way, and keeps the value under its new name", async () => {
    const ended: EndFields[] = [];
    const gate = Promise.withResolvers<boolean>();
    await shown(
      <End
        ended={ended}
        initial={withFirst({ id: "prepared", type: "value", value: {} })}
        until={async () => {
          await gate.promise;
        }}
      />
    );
    await press("Edit fields");
    const landed = document.activeElement?.textContent;
    await typeInto(textbox("Field name"), "total");
    // Leaving the name is the press's own first half.
    await act$(() => {
      textbox("Field name")?.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true })
      );
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find(({ textContent }) => textContent === "Done")
        ?.click();
    });
    const open = fieldNames();
    await act$(() => {
      gate.resolve(true);
    });

    expect({
      landed,
      open,
      ended,
      closed: hasButton("Edit fields"),
      back: document.activeElement?.textContent,
    }).toStrictEqual({
      landed: "Done",
      open: ["Total"],
      ended: [
        {
          returns: objectOf({ total: { kind: "number" } }),
          result: { total: { $expr: "args.amount" } },
        },
      ],
      closed: true,
      back: "Edit fields",
    });
  });

  it("saves a field name still being typed as End's panel closes, as Escape closes it", async () => {
    const ended: EndFields[] = [];
    await shown(
      <End
        ended={ended}
        initial={withFirst({ id: "prepared", type: "value", value: {} })}
      />
    );
    await press("Edit fields");
    await typeInto(textbox("Field name"), "total");
    await draw(null);

    expect(ended).toStrictEqual([
      {
        returns: objectOf({ total: { kind: "number" } }),
        result: { total: { $expr: "args.amount" } },
      },
    ]);
  });

  it("shows the newest fields where someone else changes them while a name is typed, offers what was typed back, and saves nothing over theirs", async () => {
    const ended: EndFields[] = [];
    const initial = withFirst({ id: "prepared", type: "value", value: {} });
    await shown(<End ended={ended} initial={initial} />);
    await press("Edit fields");
    await typeInto(textbox("Field name"), "total");
    const theirs = updateTop(initial, {
      returns: objectOf({
        paid: { kind: "number" },
        note: { kind: "string" },
      }),
      result: { paid: { $expr: "args.amount" }, note: "" },
    });
    await draw(
      <I18nProvider i18n={i18n}>
        <End ended={ended} external={theirs} initial={initial} />
      </I18nProvider>
    );
    const shownThen = fieldNames();
    await leave(textbox("Field name"));
    await press("Keep the newest");

    expect({
      shownThen,
      said: shownThen.length > 0,
      ended,
      after: fieldNames(),
    }).toStrictEqual({
      shownThen: ["Paid", "Note"],
      said: true,
      ended: [],
      after: ["Paid", "Note"],
    });
  });

  it("keeps End worked out as a whole by a formula as a Finish step renames a field, and that step's value under its new name", async () => {
    const ends: EndFields[] = [];
    const initial = updateTop(
      withFirst({ id: "finish", type: "end", result: { paid: 3 } }),
      { result: { $expr: "args" } }
    );
    await shown(
      <Harness
        ends={ends}
        initial={initial}
        saved={[]}
        task={taskOf("finish", "end", 0)}
      />
    );
    await press("Edit fields");
    await typeInto(textbox("Field name"), "total");
    await leave(textbox("Field name"));
    const draft = documentOf(drafts.at(-1) ?? "");

    expect({
      ends,
      end: draft.result,
      finish: stepRecordAt(drafts.at(-1) ?? "", "/steps/0")?.result,
    }).toStrictEqual({
      ends: [
        {
          returns: objectOf({ total: { kind: "number" } }),
          result: { $expr: "args" },
        },
      ],
      end: { $expr: "args" },
      finish: { total: 3 },
    });
  });

  it("gives a field renamed as another is removed its own value, never the removed one's", async () => {
    const ends: EndFields[] = [];
    const initial = updateTop(
      withFirst({
        id: "finish",
        type: "end",
        result: { first: "A", second: "B" },
      }),
      {
        returns: objectOf({
          first: { kind: "string" },
          second: { kind: "string" },
        }),
        result: { first: "a", second: "b" },
      }
    );
    await shown(
      <Harness
        ends={ends}
        initial={initial}
        saved={[]}
        task={taskOf("finish", "end", 0)}
      />
    );
    await press("Edit fields");
    await typeInto(named("Field name")[1], "renamed");
    await press("Remove First");

    expect({
      ends,
      finish: stepRecordAt(drafts.at(-1) ?? "", "/steps/0")?.result,
    }).toStrictEqual({
      ends: [
        {
          returns: objectOf({ renamed: { kind: "string" } }),
          result: { renamed: "b" },
        },
      ],
      finish: { renamed: "B" },
    });
  });

  it("keeps text cleared at the End empty, never leaving out what it must give", async () => {
    const ended: EndFields[] = [];
    await shown(
      <End
        ended={ended}
        initial={endDraft(objectOf({ note: { kind: "string" } }), {
          note: "Hi",
        })}
      />
    );
    await typeInto(textbox("Note"), "");
    await leave(textbox("Note"));
    await draw(
      <I18nProvider i18n={i18n}>
        <End
          ended={ended}
          initial={endDraft({ kind: "string" }, "Hi")}
          key="one"
        />
      </I18nProvider>
    );
    await typeInto(textbox("What it returns"), "");
    await leave(textbox("What it returns"));

    expect({
      ended,
      quiet: !document.body.textContent.includes("This isn't valid JSON."),
    }).toStrictEqual({
      ended: [{ result: { note: "" } }, { result: "" }],
      quiet: true,
    });
  });

  it("offers no menu at the End once all it offered is taken, as its value is edited as a formula", async () => {
    await shown(
      <End
        ended={[]}
        initial={withFirst({ id: "prepared", type: "value", value: {} })}
      />
    );
    await press("More actions");
    await pick("Edit “What it returns” as a formula");

    expect(buttonNamed("More actions")).toBeUndefined();
  });
});
