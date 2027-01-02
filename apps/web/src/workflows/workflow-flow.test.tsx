import type { CatalogEntry } from "@grasp-os/shared/connector-catalog";
// @vitest-environment happy-dom
import { isRecord } from "@grasp-os/shared/json";
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowDraft,
  WorkflowPublishedDiagram,
} from "@grasp-os/shared/workflow-resources";
import { toast } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { CoreDroppedError } from "../core/core-dropped-error.ts";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { PagePanel, PageWithPanel } from "../frame/page-panel.tsx";
import { messages as spanish } from "../locales/es/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { catalogOf } from "./canvas/step-app.tsx";
import {
  documentOf,
  stepIdsOf,
  stepRecordAt,
  stepRecordsOf,
} from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import type { CanvasAsk } from "./page-search.ts";
import { TestControl, useTestLink } from "./run-control.tsx";
import type { DraftStore } from "./use-workflow-editing.ts";
import type { ActionSource } from "./workflow-actions.ts";
import { updateStep } from "./workflow-edit.ts";
import { LiveFlow, WorkflowFlow } from "./workflow-flow.tsx";

// A workflow's Flow: its builders' draft drawn on its canvas under what
// starts it (by hand, with no trigger), a step opened from its card in a
// panel docked beside it, its fields to change, a change saved as the
// draft's next revision over the one it was made from; a step added from
// the picker where a `+` was pressed; a change the draft moved under
// kept, with why; nothing changed while Grasp's chat changes the draft.
// Escape in the panel or on its step closes it and gives focus back to
// its card, and anywhere else is left alone. Nothing drawn while the
// latest revision doesn't pass, with why. The live version someone who
// uses it sees: drawn, a step opened, with no fields, never the draft's.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every update already on its way land. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** A step as core draws it, with nothing in it. */
const task = (id: string, index: number): DiagramTask => ({
  id,
  pointer: `/steps/${index}`,
  kind: "wait",
  label: null,
  detail: "1 minute",
  guarded: false,
  app: null,
  scopes: [],
});

/** A draft at `revision` whose steps wait a minute, drawn as core would. */
const draftOf = (
  revision: number,
  ids: readonly string[],
  passes = true
): WorkflowDraft => {
  const source = JSON.stringify({
    $schema: "https://joingrasp.app/schemas/workflow.v1.json",
    steps: ids.map((id) => ({ id, type: "wait", for: "1 minute" })),
  });
  const diagram: WorkflowDiagram = { tasks: ids.map(task) };
  return {
    revision,
    source,
    problems: passes
      ? []
      : [
          {
            code: "definition.invalid",
            message: "A step is missing its type.",
            pointer: "/steps/0",
            remedy: "Give the step a type.",
          },
        ],
    diagram: passes ? diagram : null,
  };
};

const branch = (revision: number, ids: string[]): WorkflowDraft => {
  const draft = draftOf(revision, ids);
  const route: DiagramTask = {
    ...task("route", 0),
    kind: "forEach",
    detail: null,
    scopes: [
      {
        kind: "each",
        name: "item",
        guarded: false,
        tasks: ids.map((id, index) => ({
          ...task(id, index),
          pointer: `/steps/0/do/${index}`,
        })),
      },
    ],
  };
  const document = documentOf(draft.source);
  return {
    ...draft,
    source: JSON.stringify({
      ...document,
      steps: [
        {
          id: "route",
          type: "forEach",
          items: { $expr: "[1]" },
          do: document.steps,
        },
      ],
    }),
    diagram: { tasks: [route] },
  };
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

/** The steps drawn on the canvas, in order, as a screen reader lists them. */
const drawn = (): string[] =>
  [
    ...document.querySelectorAll(
      "[data-slot='workflow-canvas'] li[aria-label]"
    ),
  ].map((each) => each.getAttribute("aria-label") ?? "");

/** The card of step `name`. */
const card = (name: string): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(
    `li[aria-label="${name}"] > [data-slot='workflow-canvas-step']`
  );

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    await settled();
  });
};

/**
 * A draft kept as core keeps it, from `start`: each edit saved as the
 * next revision over the one it names, or refused with `refusal`.
 */
const storeOf = (start: WorkflowDraft, refusal?: { code: string } | Error) => {
  const saved: { revision: number; source: string }[] = [];
  let at = start;
  const store: DraftStore = {
    edit: async (input) => {
      saved.push(input);
      if (input.revision !== at.revision) {
        throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
      }
      if (refusal instanceof Error) {
        throw refusal;
      }
      if (refusal !== undefined) {
        throw Object.assign(new Error("Refused"), refusal);
      }
      at = { ...at, revision: input.revision + 1, source: input.source };
      return await Promise.resolve(at);
    },
    read: async () => await Promise.resolve(at),
  };
  return { saved, store };
};

/** Types `text` into the field named `name`, as typing lands. */
const typeInto = async (name: string, text: string): Promise<void> => {
  const field = document.querySelector<HTMLInputElement>(
    `input[aria-label='${name}']`
  );
  await act$(() => {
    if (field === null) {
      return;
    }
    field.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Presses the button named `name`. */
const pressNamed = async (name: string): Promise<void> => {
  await act$(() => {
    document
      .querySelector<HTMLButtonElement>(`button[aria-label='${name}']`)
      ?.click();
  });
};

/** Picks `words` in the open picker of what to add. */
const pick = async (words: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>("[role='option']")]
      .find((option) => option.textContent.startsWith(words))
      ?.click();
  });
};

/** The open step's panel, as its words read. */
const panel = (): string | undefined =>
  document.querySelector("[aria-label='Step']")?.textContent ?? undefined;

/** The open step's panel's rows that open, each as its button reads and whether it is open. */
const rows = (): [string, string | null][] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[aria-label='Step'] [data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
    ),
  ].map((each) => [each.textContent, each.getAttribute("aria-expanded")]);

/** The open step's panel's menu of actions. */
const panelMenu = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    "[aria-label='Step'] button[aria-label='More actions']"
  );

/** Escape pressed on `where`, as a key press lands; whether it was used. */
const escapeOn = async (where: Element | null): Promise<boolean> => {
  const press = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act$(() => {
    where?.dispatchEvent(press);
  });
  return press.defaultPrevented;
};

/** Opens step Greet in its panel, from its focused card. */
const greetOpened = async (): Promise<void> => {
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={draftOf(2, ["greet", "finished"])}
      store={storeOf(draftOf(2, ["greet", "finished"])).store}
      trigger={null}
    />
  );
  await act$(() => {
    card("Greet")?.focus();
    card("Greet")?.click();
  });
};

/** An Ask AI step called `label`, as core draws it. */
const named = (id: string, index: number, label: string) => ({
  ...task(id, index),
  kind: "generate",
  label,
});

/** The same step in the draft, reading what step `read` gives, if given. */
const reads = (id: string, title: string, read?: string) => ({
  id,
  title,
  type: "generate",
  instructions: "Read it",
  input: read === undefined ? {} : { it: { $expr: read } },
  returns: { kind: "string" },
});

/** A drag's events, each on the card of the step it names, one after another. */
const dragging = async (
  ...events: readonly (readonly [name: string, type: string])[]
): Promise<void> => {
  for (const [on, type] of events) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      dataTransfer: { setData: () => {}, effectAllowed: "all" },
    });
    // oxlint-disable-next-line no-await-in-loop -- one after another, as a hand does
    await act$(() => {
      card(on)?.dispatchEvent(event);
    });
  }
};

/** A choice between paths of these names, each step's ID its path's name, as the draft holds it and as core draws it at `pointer`: each path by its rule of `rules`, or always. */
const pathsOf = (
  [name = "", ...rest]: readonly string[],
  pointer = "/steps/0",
  [rule = "true", ...rules]: readonly string[] = []
): { step: Record<string, unknown>; drawn: DiagramTask } => {
  const id = name.toLowerCase();
  const next =
    rest.length === 0 ? undefined : pathsOf(rest, `${pointer}/else/0`, rules);
  const inner = {
    ...task(`${id}Wait`, 0),
    pointer: `${pointer}/then/0`,
  };
  return {
    step: {
      id,
      type: "if",
      case: name,
      condition: { $expr: rule },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [{ id: inner.id, type: "wait", for: "1 minute" }],
      else: next === undefined ? [] : [next.step],
    },
    drawn: {
      ...task(id, 0),
      pointer,
      kind: "if",
      detail: null,
      scopes: [
        { kind: "then", name, guarded: false, tasks: [inner] },
        {
          kind: "else",
          name: null,
          guarded: false,
          tasks: next === undefined ? [] : [next.drawn],
        },
      ],
    },
  };
};

/** The steps `source` holds. */
const stepsOf = (source: string): unknown => documentOf(source).steps;

/** Carries the card of step `name` to that of `beside`, and drops it there. */
const dropped = async (name: string, beside: string): Promise<void> => {
  await dragging(
    [name, "dragstart"],
    [beside, "dragover"],
    [beside, "drop"],
    [name, "dragend"]
  );
};

/** A draft of loops, each with its steps, at `revision`: `lists` by the loop's ID. */
const loopsOf = (
  revision: number,
  lists: Readonly<Record<string, readonly string[]>>
): WorkflowDraft => {
  const loops = Object.entries(lists);
  return {
    revision,
    source: JSON.stringify({
      steps: loops.map(([id, steps]) => ({
        id,
        type: "forEach",
        items: { $expr: "[1]" },
        do: steps.map((step) => ({ id: step, type: "wait", for: "1 minute" })),
      })),
    }),
    problems: [],
    diagram: {
      tasks: loops.map(([id, steps], at) => ({
        ...task(id, at),
        kind: "forEach",
        detail: null,
        scopes: [
          {
            kind: "each",
            name: "item",
            guarded: false,
            tasks: steps.map((step, index) => ({
              ...task(step, index),
              pointer: `/steps/${String(at)}/do/${String(index)}`,
            })),
          },
        ],
      })),
    },
  };
};

/** The loops of a saved draft and the steps in each, in order. */
const listsIn = (source: string): Record<string, string[]> => {
  const { steps } = documentOf(source);
  return Object.fromEntries(
    (Array.isArray(steps) ? steps : []).map(
      (loop: { id: string; do: { id: string }[] }) => [
        loop.id,
        loop.do.map(({ id }) => id),
      ]
    )
  );
};

/** A store of `start` whose saves each wait for `land`, core drawing what lands; `theirs` is a change of someone else's. */
const slowStoreOf = (start: WorkflowDraft) => {
  let at = start;
  let broken = false;
  let unread = false;
  const saves: { revision: number; lists: Record<string, string[]> }[] = [];
  const waiting: ((value: null) => void)[] = [];
  const store: DraftStore = {
    edit: async ({ revision, source }) => {
      saves.push({ revision, lists: listsIn(source) });
      const { promise, resolve } = Promise.withResolvers<null>();
      waiting.push(resolve);
      await promise;
      if (broken) {
        broken = false;
        throw Object.assign(new Error("Down"), { code: "internal" });
      }
      if (revision !== at.revision) {
        throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
      }
      at = loopsOf(revision + 1, listsIn(source));
      return at;
    },
    read: async () => {
      if (unread) {
        unread = false;
        throw Object.assign(new Error("Down"), { code: "internal" });
      }
      return await Promise.resolve(at);
    },
  };
  return {
    saves,
    store,
    /** The next read of the draft fails. */
    breakRead: () => {
      unread = true;
    },
    /** The next save to land fails instead, as a server that can't be reached. */
    breakNext: () => {
      broken = true;
    },
    land: async () => {
      await act$(() => {
        waiting.shift()?.(null);
      });
    },
    theirs: (lists: Record<string, string[]>) => {
      at = loopsOf(at.revision + 1, lists);
    },
  };
};

/** A draft of step `first`, which its panel changes, then one to move. */
const draftAfter = (first: Record<string, unknown>): WorkflowDraft => {
  const base = draftOf(2, ["first", "send"]);
  const document = documentOf(base.source);
  return {
    ...base,
    source: JSON.stringify({
      ...document,
      args: { kind: "object", fields: { customer: { kind: "string" } } },
      bindings: { decisions: { approval: { contract: "grasp/approval" } } },
      steps: [
        { id: "first", ...first },
        { id: "send", type: "wait", for: "1 minute" },
      ],
    }),
    diagram: {
      tasks: [
        { ...task("first", 0), kind: String(first.type) },
        task("send", 1),
      ],
    },
  };
};

const rule = (value: string) => ({
  $expr: `args.customer == ${JSON.stringify(value)}`,
});

/** What the builder is told of someone else's change. */
const told = () =>
  ["The draft changed meanwhile", "changed while you were typing"].filter(
    (words) => document.body.textContent.includes(words)
  );

/** Types the rule's value, then presses `button` with nothing in between; `meanwhile` is what someone else then writes. */
const pressed = async (
  draft: WorkflowDraft,
  button: string,
  meanwhile?: Record<string, unknown>,
  answer?: string
) => {
  const { saved, store } = storeOf(draft);
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={draft}
      store={{
        ...store,
        edit: async (input) => {
          const next = await store.edit(input);
          return meanwhile === undefined || saved.length > 1
            ? next
            : {
                ...next,
                source: updateStep(next.source, "/steps/0", meanwhile),
              };
        },
      }}
      trigger={null}
    />
  );
  await act$(() => {
    card("First")?.click();
  });
  if (document.querySelector("input[aria-label^='Compare']") === null) {
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find(({ textContent }) => textContent.startsWith("More options"))
        ?.click();
    });
  }
  await typeInto("Compare Customer with", "b");
  await act$(() => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent === button)
      ?.click();
  });
  const said = [told()];
  if (answer !== undefined) {
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find(({ textContent }) => textContent === answer)
        ?.click();
    });
    said.push(told());
  }
  const steps = saved.map(({ source }) => stepsOf(source));
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return { steps, said };
};

/** Each save's steps: a rule and how many its Yes holds, else a step's ID. */
const seen = async (...pressing: Parameters<typeof pressed>) => {
  const { steps, said } = await pressed(...pressing);
  return {
    said,
    steps: steps.map((each) =>
      (Array.isArray(each) ? each : []).map((step: unknown) => {
        const record = isRecord(step) ? step : {};
        const held = record.condition ?? record.if;
        return [
          record.id,
          isRecord(held) ? held.$expr : undefined,
          Array.isArray(record.then) ? record.then.length : undefined,
        ];
      })
    ),
  };
};

/** A Flow of waits, open: `failing` has the save that `meanwhile` starts fail once `meanwhile` is done, and `saves` are those that went through. */
const flakyFlow = async (ids: readonly string[]) => {
  const start = draftOf(3, ids);
  let at = start;
  let broken: Promise<null> | undefined;
  const saves: { ids: string[]; first: unknown }[] = [];
  const store: DraftStore = {
    edit: async ({ revision, source }) => {
      await Promise.resolve();
      if (broken !== undefined) {
        const down = broken;
        broken = undefined;
        await down;
        throw Object.assign(new Error("Down"), { code: "internal" });
      }
      const now = [...stepIdsOf(documentOf(source))];
      saves.push({ ids: now, first: stepRecordAt(source, "/steps/0")?.for });
      at = { ...draftOf(revision + 1, now), source };
      return at;
    },
    read: async () => await Promise.resolve(at),
  };
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={start}
      store={store}
      trigger={null}
    />
  );
  return {
    saves,
    failing: async (meanwhile: () => Promise<void>): Promise<void> => {
      const { promise, resolve } = Promise.withResolvers<null>();
      broken = promise;
      await meanwhile();
      await act$(() => {
        resolve(null);
      });
    },
  };
};

/** Whether the card of step `name` says that what was typed in its panel isn't saved. */
const saysUnsaved = (name: string): boolean =>
  card(name)?.textContent.includes("Not saved yet") === true;

/** Whether step `name` can be carried to another place. */
const movable = (name: string): boolean =>
  card(name)?.getAttribute("draggable") === "true";

/** Opens step `name` in its panel. */
const openStep = async (name: string): Promise<void> => {
  await act$(() => {
    card(name)?.click();
  });
};

/** Types how long the open wait takes, and leaves the field, which saves it. */
const waitFor = async (count: string): Promise<void> => {
  await typeInto("How many", count);
  await act$(() => {
    document
      .querySelector("input[aria-label='How many']")
      ?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
};

/** Picks `item` in the menu named `menu`. */
const chooseIn = async (menu: string, item: string): Promise<void> => {
  await act$(() => {
    document
      .querySelector(`[aria-label="${menu}"]`)
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
  });
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(({ textContent }) => textContent === item)
      ?.click();
  });
};

/** The page round the editor, which draws it again as it hears of something not saved yet. */
const PageOf = ({
  draft,
  store,
}: {
  draft: WorkflowDraft;
  store: DraftStore;
}) => {
  const [unsaved, setUnsaved] = useState<Unsaved>();
  return (
    <>
      <output>{unsaved?.state}</output>
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        onUnsaved={setUnsaved}
        store={store}
        trigger={null}
      />
    </>
  );
};

/** The editor under the bar's Test, as the page has them, on its canvas unless `away`. */
const Tested = ({
  live = null,
  paused = false,
  blocked,
  away: elsewhere = false,
  ...flow
}: Omit<ComponentProps<typeof WorkflowFlow>, "test" | "live"> & {
  live?: number | null;
  paused?: boolean;
  blocked?: string;
}) => {
  const link = useTestLink();
  const [away, setAway] = useState(elsewhere);
  return (
    <>
      <TestControl
        blocked={blocked}
        link={link}
        live={live}
        name="Review"
        onTest={() => {
          setAway(false);
          link.toggle.current?.();
        }}
        paused={paused}
        shown={!away}
        workflow="review"
      />
      <WorkflowFlow {...flow} away={away} test={link} />
    </>
  );
};

/**
 * The editor under its bar as `flow` has it, with a live version that takes
 * whatever it is given, if one is live; and what the UI SDK warned of a
 * tooltip by now (`warned`): it checks what one names a task after it is drawn.
 */
const underBar = async (flow: ComponentProps<typeof Tested>) => {
  const tooltips: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((words: unknown) => {
    if (String(words).startsWith("[ui-sdk] tooltip")) {
      tooltips.push(String(words));
    }
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Tested {...flow} /> }),
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async <T,>(
          read: (session: {
            workflowResources: {
              startForm: () => Promise<{ version: number; args: null }>;
            };
          }) => Promise<T>
        ): Promise<T> =>
          await read({
            workflowResources: {
              startForm: async () =>
                await Promise.resolve({ version: 3, args: null }),
            },
          }),
      },
    },
  });
  await shown(<RouterProvider router={router} />);
  return {
    warned: async (): Promise<string[]> => {
      await act(async () => {
        const { promise, resolve } = Promise.withResolvers<null>();
        setTimeout(() => {
          resolve(null);
        }, 0);
        await promise;
      });
      return tooltips;
    },
  };
};

/** The bar's Test alone, before its canvas has told it more than `standing`. */
const BarTest = ({
  standing,
  blocked,
}: {
  standing: ComponentProps<typeof TestControl>["link"]["standing"];
  blocked?: string | undefined;
}) => {
  const link = useTestLink();
  return (
    <TestControl
      blocked={blocked}
      link={{ ...link, standing }}
      live={null}
      name="Review"
      onTest={vi.fn<() => void>()}
      paused={false}
      shown
      workflow="review"
    />
  );
};

/** What the tooltip of `control` says of it. */
const tooltipOf = (control: Element | null): string | undefined =>
  (control?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent)
    .find((words) => words !== undefined);

const testWindow = (): Element | null =>
  document.querySelector("[data-slot='test-window']");

/** A dialog over the page: what starts a run, or Test's sheet. */
const dialog = (): Element | null =>
  document.querySelector("[role='dialog'][aria-modal]");

/** Presses Z with nothing in focus, held with `keys`. */
const pressZ = async (keys: KeyboardEventInit): Promise<void> => {
  await act$(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", bubbles: true, ...keys })
    );
  });
};

const labelled = (name: string): HTMLButtonElement | null =>
  document.querySelector(`button[aria-label='${name}']`);

/** Whether the canvas says a change didn't go through. */
const saysFailed = (): boolean =>
  document.body.textContent.includes("Your change didn't go through");

/** Presses the button that says `words`. */
const pressSaying = async (words: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent === words)
      ?.click();
  });
};

/** Step `id`, which gets an order of a shop. */
const getsOrder = (id: string) => ({
  id,
  type: "call",
  connection: "shop",
  action: "orders.get",
  args: {},
});

/** A draft of these steps, of which `halt` stops the run and the others wait. */
const withStop = (ids: readonly string[]): WorkflowDraft => {
  const base = draftOf(3, ids);
  return {
    ...base,
    source: JSON.stringify({
      ...documentOf(base.source),
      steps: ids.map((id) =>
        id === "halt"
          ? { id, type: "raise", error: { code: "run.halt", message: "x" } }
          : { id, type: "wait", for: "1 minute" }
      ),
    }),
    diagram: {
      tasks: ids.map((id, index) => ({
        ...task(id, index),
        ...(id === "halt" ? { kind: "raise" } : {}),
      })),
    },
  };
};

/** The actions of an app that sends mail, one core describes as `prepared` settles. */
const mailActions = (prepared?: Promise<unknown>): ActionSource => ({
  seen: () => null,
  soulsSeen: () => null,
  souls: async () => await Promise.resolve([]),
  list: async () =>
    await Promise.resolve({
      actions: [
        {
          source: "native",
          connector: "microsoft-365",
          app: "Microsoft 365",
          action: "users.sendMail",
          description: "Sends a message from a mailbox, keeping a copy.",
          readOnly: false,
          connections: ["connection-1"],
          status: "available",
        },
      ],
      apps: [],
    }),
  functions: async () => await Promise.resolve([]),
  prepare: async () => {
    await prepared;
    return { contract: "action/microsoft-365/abc", title: "Microsoft 365" };
  },
  input: async () => await Promise.reject(new Error("Not asked here")),
});

/** The order of the steps of each draft saved as `run` changes a Flow of `start`. */
const inFlow = async (
  start: WorkflowDraft,
  run: () => Promise<void>
): Promise<string[][]> => {
  const { saved, store } = storeOf(start);
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={start}
      store={store}
      trigger={null}
    />
  );
  await run();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return saved.map(({ source }) => [...stepIdsOf(documentOf(source))]);
};

/** A draft of these steps, all waits, of which `bo` waits until what `ada` gives. */
const draftReading = (revision: number, ids: readonly string[]) => {
  const base = draftOf(revision, ids);
  return {
    ...base,
    source: JSON.stringify({
      ...documentOf(base.source),
      steps: ids.map((id) =>
        id === "bo"
          ? { id, type: "wait", until: { $expr: "ada.at" } }
          : { id, type: "wait", for: "1 minute" }
      ),
    }),
  };
};

/** Whether a wait's panel is open, and whether it asks before a delete. */
const panelNow = () => ({
  field: document.querySelector("input[aria-label='How many']") !== null,
  asked: document.body.textContent.includes("Delete anyway"),
});

/** What shows once Ada, which Bo reads, is deleted by Try again on a draft that by then holds the steps `theirs`, `meanwhile` done as it saves; and after an Undo. */
const deletedAgain = async (
  theirs: readonly string[],
  meanwhile?: () => Promise<void>
) => {
  const start = draftReading(3, ["ada", "bo", "cy"]);
  let at = draftReading(4, theirs);
  const { promise: saved, resolve: save } = Promise.withResolvers<null>();
  const store: DraftStore = {
    edit: async ({ revision, source }) => {
      if (revision !== at.revision) {
        throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
      }
      await saved;
      at = {
        ...draftOf(revision + 1, [...stepIdsOf(documentOf(source))]),
        source,
      };
      return at;
    },
    read: async () => await Promise.resolve(at),
  };
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={start}
      store={store}
      trigger={null}
    />
  );
  await chooseIn("More for Ada", "Delete");
  const { asked } = panelNow();
  await pressSaying("Delete anyway");
  [...document.querySelectorAll("button")]
    .find(({ textContent }) => textContent === "Try again")
    ?.focus();
  await pressSaying("Try again");
  await meanwhile?.();
  await act$(() => {
    save(null);
  });
  const after = {
    ...panelNow(),
    focused: document.activeElement !== document.body,
  };
  await pressNamed("Undo");
  const undone = panelNow();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return { asked, after, undone };
};

/** A Stop, as the draft's text has it. */
const stopNamed = (id: string) => ({
  id,
  type: "raise",
  error: { code: `run.${id}`, message: "x" },
});

/** A draft of a branch, Route, whose Yes stops the run (`onlyIf`: only by a rule of its own) and whose No holds a Stop too where it is to, among the waits `before` and `after` it. */
const withRoute = ({
  before = [],
  after = [],
  noStops = false,
  onlyIf,
}: {
  before?: readonly string[];
  after?: readonly string[];
  noStops?: boolean;
  onlyIf?: string;
}): WorkflowDraft => {
  const ids = [...before, "route", ...after];
  const base = draftOf(3, ids);
  const at = before.length;
  const no = noStops ? ["refuse"] : [];
  const way = (kind: "then" | "else", steps: readonly string[]) => ({
    kind,
    name: null,
    guarded: false,
    tasks: steps.map((id, index) => ({
      ...task(id, index),
      kind: "raise",
      guarded: kind === "then" && onlyIf !== undefined,
      pointer: `/steps/${String(at)}/${kind}/${String(index)}`,
    })),
  });
  return {
    ...base,
    source: JSON.stringify({
      ...documentOf(base.source),
      steps: ids.map((id) =>
        id === "route"
          ? {
              id,
              type: "if",
              condition: { $expr: "args.late" },
              // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
              then: [
                {
                  ...stopNamed("halt"),
                  ...(onlyIf === undefined ? {} : { if: { $expr: onlyIf } }),
                },
              ],
              else: no.map(stopNamed),
            }
          : { id, type: "wait", for: "1 minute" }
      ),
    }),
    diagram: {
      tasks: ids.map((id, index) => ({
        ...task(id, index),
        ...(id === "route"
          ? {
              kind: "if" as const,
              scopes: [way("then", ["halt"]), way("else", no)],
            }
          : {}),
      })),
    },
  };
};

/** Adds a Stop to Route's No. */
const stopOnNo = async (): Promise<void> => {
  await pressNamed("Add a step to No");
  await pick("Stop with an error");
};

/** A link that asks nothing. */
const noAsk: CanvasAsk = {
  step: undefined,
  testRun: undefined,
  start: undefined,
};

/** Lays the canvas out wide, as happy-dom doesn't: Test docks beside its frame. */
const wideCanvas = (): void => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 1280, height: 800 })
  );
};

describe("a workflow's Flow", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("says what a step still needs, and who decides it, in the language now chosen, the draft unchanged", async () => {
    const start = draftOf(3, ["greet"]);
    const draft: WorkflowDraft = {
      ...start,
      source: JSON.stringify({
        steps: [
          { id: "greet", type: "wait", for: "1 minute" },
          {
            id: "approve",
            type: "decide",
            prompt: "May this invoice be paid to the supplier this week?",
            recipients: ["role:admin"],
            timeout: "1 day",
          },
        ],
      }),
      diagram: {
        tasks: [
          { ...task("greet", 0), kind: "wait", detail: null },
          { ...task("approve", 1), kind: "decide", detail: null },
        ],
      },
      problems: [
        {
          code: "call.missing_input",
          message: "It lacks a time.",
          pointer: "/steps/0/args",
          remedy: "Give it one.",
        },
      ],
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );
    const before = [card("Greet"), card("Approve")].map(
      (each) => each?.textContent
    );
    const { locale } = i18n;
    await act$(() => {
      i18n.load("nl", dutch);
      i18n.activate("nl");
    });
    const after = [card("Greet"), card("Approve")].map(
      (each) => each?.textContent
    );
    await act$(() => {
      i18n.activate(locale);
    });

    expect({ before, after }).toStrictEqual({
      before: [
        "GreetFill in its details",
        "ApproveMay this invoice be paid to the supplier this week?Admins · 1 day",
      ],
      after: [
        "GreetVul de gegevens in",
        "ApproveMay this invoice be paid to the supplier this week?Beheerders · 1 dag",
      ],
    });
  });

  it("draws no step again but the one it leaves and the one it opens, as its builder goes from one to another", async () => {
    const ids = ["one", "two", "three", "four", "five", "six"];
    const read = new Set<string>();
    const start = draftOf(3, ids);
    const draft: WorkflowDraft = {
      ...start,
      diagram: {
        tasks: ids.map((id, index) => ({
          ...task(id, index),
          // Read as its card is drawn.
          get guarded() {
            read.add(id);
            return false;
          },
        })),
      },
    };
    const { store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    const first = read.size;
    await openStep("Three");
    read.clear();
    await openStep("Six");
    const others = [...read].filter((id) => id !== "three" && id !== "six");

    expect({
      first,
      others,
      open: card("Six")?.getAttribute("aria-pressed"),
    }).toStrictEqual({ first: 6, others: [], open: "true" });
  });

  it("opens its Start filled in as a link asks, and no longer filled in once it was closed", async () => {
    const draft = draftOf(2, ["greet", "finished"]);
    const { store } = storeOf(draft);
    const start = {
      kind: "schedule" as const,
      cron: "0 8 * * 1",
      timeZone: "UTC",
    };
    const given: unknown[] = [];
    await shown(
      <WorkflowFlow
        ask={{ ...noAsk, start }}
        catalog={new Map()}
        draft={draft}
        renderStarts={({ prefill }) => {
          given.push(prefill);
          return <p>Starts</p>;
        }}
        store={store}
        trigger={null}
      />
    );
    const asked = given.at(-1);
    await act$(() => {
      card("Greet")?.click();
    });
    await act$(() => {
      document
        .querySelector<HTMLElement>("button[aria-label^='What starts it']")
        ?.click();
    });

    expect({ asked, later: given.at(-1) }).toStrictEqual({
      asked: start,
      later: undefined,
    });
  });

  it("opens the step a link asks for, which stays closed once closed, and nothing for one the draft no longer has", async () => {
    const draft = draftOf(2, ["greet", "finished"]);
    const { store } = storeOf(draft);
    const flow = (ask: CanvasAsk) => (
      <WorkflowFlow
        ask={ask}
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    const ask = { ...noAsk, step: "greet" };
    await shown(flow(ask));
    const asked = panel();
    await act$(() => {
      card("Greet")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{flow(ask)}</I18nProvider>);
    });
    const closed = panel();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(flow({ ...noAsk, step: "gone" }));

    expect(asked).toContain("Greet");
    expect({ closed, gone: panel(), drawn: drawn() }).toStrictEqual({
      closed: undefined,
      gone: undefined,
      drawn: ["Greet", "Finished"],
    });
  });

  it("draws the draft under what starts it, opens a step in its panel with its fields to change, saves a new title on Enter as the draft's next revision, and closes it with Escape back to its card", async () => {
    const draft = draftOf(2, ["greet", "finished"]);
    const { saved, store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    const starts = document.querySelector(
      "[data-slot='workflow-canvas-world']"
    )?.textContent;
    await act$(() => {
      card("Greet")?.click();
    });
    const opened = panel();
    const closedRows = rows();
    const essentials = document.querySelector(
      "[aria-label='Step'] form"
    )?.textContent;
    const count = document.querySelector<HTMLInputElement>(
      "input[aria-label='How many']"
    )?.value;
    await act$(() => {
      document
        .querySelector<HTMLElement>("[aria-label='Step'] h2 button")
        ?.click();
    });
    await typeInto("Title", "Say hello");
    await act$(() => {
      document
        .querySelector("input[aria-label='Title']")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
    });
    await act$(() => {
      document
        .querySelector("[aria-label='Step']")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
    });

    expect({
      drawn: drawn(),
      starts: starts?.includes("By hand or from a chat"),
      opened: [opened?.includes("Read only"), opened?.includes("Greet")],
      rows: closedRows,
      essentials: essentials?.includes("Waits for"),
      count,
      saved: saved.map(({ revision, source }) => [
        revision,
        stepRecordAt(source, "/steps/0"),
      ]),
      closed: panel(),
      focused: document.activeElement === card("Greet"),
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      starts: true,
      opened: [false, true],
      // Its rule for whether it runs, as every step but a branch has.
      rows: [["More options", "false"]],
      essentials: true,
      count: "1",
      saved: [
        [2, { id: "greet", type: "wait", for: "1 minute", title: "Say hello" }],
      ],
      closed: undefined,
      focused: true,
    });
  });

  it("saves two quick moves in two lists, the second made while the first is still saving, and one already carried as it lands", async () => {
    const draft = loopsOf(3, {
      north: ["ada", "bo", "cy"],
      south: ["di", "ed"],
    });
    const { saves, store, land } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped("Ada", "Bo");
    await dropped("Ed", "Di");
    const meanwhile = saves.length;
    // A third is picked up before the first lands, and let go after.
    await dragging(["Cy", "dragstart"], ["Bo", "dragover"]);
    await land();
    await dragging(["Bo", "dragover"], ["Bo", "drop"], ["Cy", "dragend"]);
    await land();
    await land();

    expect({ meanwhile, saves, drawn: drawn() }).toStrictEqual({
      // One save at a time, each over the one before.
      meanwhile: 1,
      saves: [
        {
          revision: 3,
          lists: { north: ["bo", "ada", "cy"], south: ["di", "ed"] },
        },
        {
          revision: 4,
          lists: { north: ["bo", "ada", "cy"], south: ["ed", "di"] },
        },
        {
          revision: 5,
          lists: { north: ["cy", "bo", "ada"], south: ["ed", "di"] },
        },
      ],
      drawn: ["North", "Cy", "Bo", "Ada", "South", "Ed", "Di"],
    });
  });

  it("moves a branch right after a step in it, and never turns a move round that the one before it already made", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo"], south: ["di"] });
    const { saves, store, land } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    // Both seen on the first drawing: Bo over Ada is what the first made.
    await dropped("Ada", "Bo");
    await dropped("Bo", "Ada");
    await dropped("North", "South");
    await land();
    await land();

    expect(saves.map(({ lists }) => lists)).toStrictEqual([
      { north: ["bo", "ada"], south: ["di"] },
      { south: ["di"], north: ["bo", "ada"] },
    ]);
  });

  it("puts a step moved twice right where the second drop said, though the first already took it past there", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo", "cy", "di"] });
    const { saves, store, land } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    // Both on the first drawing: before Ada, then before Cy after all.
    await dropped("Di", "Ada");
    await dropped("Di", "Cy");
    await land();
    await land();

    expect(saves.map(({ lists }) => lists.north)).toStrictEqual([
      ["di", "ada", "bo", "cy"],
      ["ada", "bo", "di", "cy"],
    ]);
  });

  it("keeps the notice of a move that couldn't be saved, the next one waiting behind it", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo"], south: ["di", "ed"] });
    const { saves, store, land, breakNext } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped("Ada", "Bo");
    await dropped("Di", "Ed");
    breakNext();
    await land();
    const failed = {
      saves: saves.length,
      said: document.body.textContent.includes("Your change didn't go through"),
    };
    await pressSaying("Try again");
    await land();
    await land();

    expect({ failed, last: saves.at(-1)?.lists }).toStrictEqual({
      failed: { saves: 1, said: true },
      last: { north: ["bo", "ada"], south: ["ed", "di"] },
    });
  });

  it("drops the moves waiting behind one that failed on Refresh, as they were made on the drawing it leaves, and takes the next", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo", "cy"] });
    const { saves, store, land, breakNext, theirs } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    // One that couldn't be saved.
    await dropped("Cy", "Ada");
    await dropped("Bo", "Ada");
    breakNext();
    await land();
    await pressSaying("Refresh");
    await land();
    const afterFailure = { saves: saves.length, drawn: drawn() };
    // One refused, as someone else wrote it meanwhile.
    await dropped("Ada", "Bo");
    await dropped("Cy", "Bo");
    theirs({ north: ["cy", "ada", "bo"] });
    await land();
    await pressSaying("Refresh");
    await land();
    const afterTheirs = { saves: saves.length, drawn: drawn() };
    // On the drawing it now shows, a move is made as ever.
    await dropped("Bo", "Cy");
    await land();

    expect({
      afterFailure,
      afterTheirs,
      last: [saves.length, saves.at(-1)],
    }).toStrictEqual({
      afterFailure: { saves: 1, drawn: ["North", "Ada", "Bo", "Cy"] },
      afterTheirs: { saves: 2, drawn: ["North", "Cy", "Ada", "Bo"] },
      last: [3, { revision: 4, lists: { north: ["bo", "cy", "ada"] } }],
    });
  });

  it("keeps the moves waiting for Try again when Refresh couldn't read the draft", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo"], south: ["di", "ed"] });
    const { saves, store, land, breakNext, breakRead } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped("Ada", "Bo");
    await dropped("Di", "Ed");
    breakNext();
    await land();
    breakRead();
    await pressSaying("Refresh");
    const refreshed = saves.length;
    await pressSaying("Try again");
    await land();
    await land();

    expect({ refreshed, last: saves.at(-1)?.lists }).toStrictEqual({
      refreshed: 1,
      last: { north: ["bo", "ada"], south: ["ed", "di"] },
    });
  });

  it("keeps a move that couldn't be saved, and the one asked for before it failed, while a step is added and a field changed", async () => {
    const { saves, failing } = await flakyFlow(["ada", "bo", "cy"]);
    await failing(async () => {
      await dropped("Cy", "Ada");
      await dropped("Bo", "Ada");
    });
    await pressNamed("Add a step after Cy");
    await pick("Wait");
    await act$(() => {
      card("Ada")?.click();
    });
    await waitFor("5");
    const meanwhile = { saves: [...saves], said: saysFailed() };
    await pressSaying("Try again");

    expect({
      meanwhile,
      after: saves.slice(meanwhile.saves.length).map(({ ids }) => ids),
      said: saysFailed(),
    }).toStrictEqual({
      meanwhile: {
        saves: [
          { ids: ["ada", "bo", "cy", "wait"], first: "1 minute" },
          { ids: ["ada", "bo", "cy", "wait"], first: "5 minutes" },
        ],
        said: true,
      },
      after: [
        ["cy", "ada", "bo", "wait"],
        ["cy", "bo", "ada", "wait"],
      ],
      said: false,
    });
  });

  it("offers no other move while one couldn't be saved, duplicates a step at once, and offers moves again after Try again", async () => {
    const { saves, failing } = await flakyFlow(["ada", "bo", "cy"]);
    const before = movable("Bo");
    await failing(async () => {
      await dropped("Cy", "Ada");
    });
    const failed = movable("Bo");
    await dropped("Bo", "Ada");
    await chooseIn("More for Bo", "Duplicate");
    const duplicated = saves.map(({ ids }) => ids);
    await pressSaying("Try again");

    expect({
      movable: [before, failed, movable("Bo")],
      duplicated,
      after: saves.slice(duplicated.length).map(({ ids }) => ids),
    }).toStrictEqual({
      movable: [true, false, true],
      duplicated: [["ada", "bo", "bo2", "cy"]],
      after: [["cy", "ada", "bo", "bo2"]],
    });
  });

  it.each([
    { why: "can't be saved as it is", count: "" },
    { why: "couldn't be saved", count: "4" },
  ])(
    "copies no step from its card while what was typed in it $why: opens it for that first, and copies it once that is thrown away and it is asked again",
    async ({ count }) => {
      const { saves, failing } = await flakyFlow(["ada", "bo"]);
      await openStep("Ada");
      const type = async () => {
        await waitFor(count);
      };
      // What can't be saved as it is never gets as far as a save.
      await (count === "" ? type() : failing(type));
      await pressNamed("Close");
      await chooseIn("More for Ada", "Duplicate");
      const asked = {
        ids: saves.map(({ ids }) => ids),
        opened: panel()?.includes("Not saved yet"),
      };
      await pressSaying("Discard");
      const discarded = saves.length;
      await chooseIn("More for Bo", "Duplicate");
      await chooseIn("More for Ada", "Duplicate");

      expect({
        asked,
        discarded,
        ids: saves.map(({ ids }) => ids),
      }).toStrictEqual({
        asked: { ids: [], opened: true },
        discarded: 0,
        ids: [
          ["ada", "bo", "bo2"],
          ["ada", "ada2", "bo", "bo2"],
        ],
      });
    }
  );

  it("copies another step from its card at once while one holds what can't be saved", async () => {
    const { saves } = await flakyFlow(["ada", "bo"]);
    await openStep("Ada");
    await waitFor("");
    await chooseIn("More for Bo", "Duplicate");

    expect(saves.map(({ ids }) => ids)).toStrictEqual([["ada", "bo", "bo2"]]);
  });

  it("copies a step from its card once, with what was typed in it, once Try again saves that", async () => {
    const { saves, failing } = await flakyFlow(["ada", "bo"]);
    await openStep("Ada");
    await failing(async () => {
      await waitFor("4");
    });
    await chooseIn("More for Ada", "Duplicate");
    await chooseIn("More for Ada", "Duplicate");
    const before = saves.length;
    await pressSaying("Try again");

    expect({ before, saves }).toStrictEqual({
      before: 0,
      saves: [
        { ids: ["ada", "bo"], first: "4 minutes" },
        { ids: ["ada", "ada2", "bo"], first: "4 minutes" },
      ],
    });
  });

  it("keeps two changes that couldn't be saved, each for a Try again of its own", async () => {
    const { saves, failing } = await flakyFlow(["ada", "bo"]);
    await failing(async () => {
      await dropped("Bo", "Ada");
    });
    await failing(async () => {
      await pressNamed("Add a step after Bo");
      await pick("Wait");
    });
    await pressSaying("Try again");
    const first = saysFailed();
    await pressSaying("Try again");

    expect({
      saves: saves.map(({ ids }) => ids),
      said: [first, saysFailed()],
    }).toStrictEqual({
      saves: [
        ["bo", "ada"],
        ["bo", "wait", "ada"],
      ],
      said: [true, false],
    });
  });

  it.each([{ way: "typed again" }, { way: "discarded" }])(
    "makes each move at once though a field couldn't be saved, and none later as that is $way",
    async ({ way }) => {
      const { saves, failing } = await flakyFlow(["ada", "bo", "cy"]);
      await act$(() => {
        card("Ada")?.click();
      });
      await failing(async () => {
        await waitFor("4");
        // Asked for while the field is still saving.
        await dropped("Cy", "Bo");
      });
      await dropped("Bo", "Cy");
      const moved = { saves: [...saves], said: saysFailed() };
      await (way === "discarded" ? pressSaying("Discard") : waitFor("5"));

      expect({
        moved,
        after: saves.slice(moved.saves.length),
        said: saysFailed(),
      }).toStrictEqual({
        moved: {
          saves: [
            { ids: ["ada", "cy", "bo"], first: "1 minute" },
            { ids: ["ada", "bo", "cy"], first: "1 minute" },
          ],
          said: true,
        },
        after:
          way === "discarded"
            ? []
            : [{ ids: ["ada", "bo", "cy"], first: "5 minutes" }],
        said: false,
      });
    }
  );

  it.each([
    { why: "can't be saved as it is", count: "" },
    { why: "couldn't be saved", count: "4" },
  ])(
    "says on a step's card, its panel closed, that what was typed in it $why, and no more once it is discarded",
    async ({ count }) => {
      const { failing } = await flakyFlow(["ada", "bo"]);
      await openStep("Ada");
      const said: Record<string, boolean[]> = {};
      const note = (when: string) => {
        said[when] = [saysUnsaved("Ada"), saysUnsaved("Bo")];
      };
      await failing(async () => {
        await waitFor(count);
        note("open");
        await pressNamed("Close");
        if (count !== "") {
          note("on its way");
        }
      });
      note("closed");
      await openStep("Ada");
      note("open again");
      await pressSaying("Discard");
      await pressNamed("Close");
      note("discarded");

      expect(said).toStrictEqual({
        open: [false, false],
        ...(count === "" ? {} : { "on its way": [false, false] }),
        closed: [true, false],
        "open again": [false, false],
        discarded: [false, false],
      });
    }
  );

  it("keeps both quick moves for Try again when someone else changed the draft, and theirs with them", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo"], south: ["di", "ed"] });
    const { saves, store, land, theirs } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped("Ada", "Bo");
    await dropped("Di", "Ed");
    theirs({ north: ["ada", "bo", "cy"], south: ["di", "ed"] });
    await land();
    const refused = saves.length;
    await pressSaying("Try again");
    await land();
    await land();

    expect({ refused, last: saves.slice(1) }).toStrictEqual({
      // The second waits: over the same old draft it would be refused too.
      refused: 1,
      last: [
        {
          revision: 4,
          lists: { north: ["bo", "ada", "cy"], south: ["di", "ed"] },
        },
        {
          revision: 5,
          lists: { north: ["bo", "ada", "cy"], south: ["ed", "di"] },
        },
      ],
    });
  });

  it("moves nothing while Grasp changes the draft", async () => {
    const draft = loopsOf(3, { north: ["ada", "bo"] });
    const { saves, store } = slowStoreOf(draft);
    await shown(
      <WorkflowFlow
        busy
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped("Ada", "Bo");
    expect({
      draggable: card("Ada")?.getAttribute("draggable"),
      saves,
    }).toStrictEqual({ draggable: null, saves: [] });
  });

  it("keeps the first key typed in a field just emptied, though the editor and its page hear of it only then", async () => {
    const listened = vi.spyOn(HTMLInputElement.prototype, "addEventListener");
    const start = draftOf(3, ["hold"]);
    const { saved, store } = storeOf(start);
    await shown(<PageOf draft={start} store={store} />);
    await openStep("Hold");
    const count = document.querySelector<HTMLInputElement>(
      "input[aria-label='How many']"
    );
    // What the field has listening for its keys, in order.
    const heard = listened.mock.calls.flatMap(([type, listener], call) =>
      type === "input" &&
      typeof listener === "function" &&
      listened.mock.contexts[call] === count
        ? [listener]
        : []
    );
    /** A key as a browser has it: in the field first, then heard by one listener after another, what each leaves waiting done in between. */
    const key = async (text: string) => {
      if (count === null) {
        return;
      }
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(count, text);
      const event = new Event("input", { bubbles: true });
      Object.defineProperty(event, "target", { value: count });
      vi.stubGlobal("event", event);
      for (const listener of heard) {
        listener.call(count, event);
        // oxlint-disable-next-line no-await-in-loop -- one after another
        await settled();
      }
      vi.unstubAllGlobals();
    };
    // Drawn as React draws: `act` would draw all there is before the next key.
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
    await key("");
    await key("3");
    const typed = count?.value;
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    // Left, it is saved: the editor heard the key too.
    await act$(() => {
      count?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect({
      typed,
      saved: saved.map(({ source }) => documentOf(source).steps),
    }).toStrictEqual({
      typed: "3",
      saved: [[{ id: "hold", type: "wait", for: "3 minutes" }]],
    });
  });

  it("moves, adds and copies nothing that would leave a step behind a Stop, says why, and lets one there already out", async () => {
    const said = vi.spyOn(toast, "warning");
    expect({
      moved: await inFlow(withStop(["ada", "bo", "halt"]), async () => {
        await dropped("Halt", "Bo");
      }),
      added: await inFlow(withStop(["ada", "bo"]), async () => {
        await pressNamed("Add a step before Bo");
        await pick("Stop with an error");
      }),
      finished: await inFlow(withStop(["ada", "bo"]), async () => {
        await pressNamed("Add a step before Bo");
        await pick("Finish successfully");
      }),
      copied: await inFlow(withStop(["ada", "halt"]), async () => {
        await chooseIn("More for Halt", "Duplicate");
      }),
      said: [...said.mock.calls],
      freed: await inFlow(withStop(["halt", "ada", "bo"]), async () => {
        await dropped("Ada", "Halt");
      }),
      last: await inFlow(withStop(["ada"]), async () => {
        await pressNamed("Add a step after Ada");
        await pick("Stop with an error");
      }),
      again: said.mock.calls.length,
    }).toStrictEqual({
      moved: [],
      added: [],
      finished: [],
      copied: [],
      said: [
        "Nothing can run after “Halt”",
        "Nothing can run after “Stop”",
        "Nothing can run after “Finish”",
        "Nothing can run after “Halt”",
      ].map((title) => [
        title,
        {
          description:
            "It always ends the run. Put it last or in a branch, or add a rule under More options first.",
        },
      ]),
      freed: [["ada", "halt", "bo"]],
      last: [["ada", "stop"]],
      again: 4,
    });
  });

  it("moves, adds and copies nothing that would leave a step behind a branch each way of which stops, and lets one there already out", async () => {
    const said = vi.spyOn(toast, "warning");

    expect({
      added: await inFlow(withRoute({ after: ["ada"] }), stopOnNo),
      moved: await inFlow(
        withRoute({ before: ["ada"], noStops: true }),
        async () => {
          await dropped("Route", "Ada");
        }
      ),
      copied: await inFlow(withRoute({ noStops: true }), async () => {
        await chooseIn("More for Route", "Duplicate");
      }),
      said: said.mock.calls,
      freed: await inFlow(
        withRoute({ after: ["ada", "bo"], noStops: true }),
        async () => {
          await dropped("Ada", "Route");
        }
      ),
      last: await inFlow(withRoute({}), stopOnNo),
      byRule: await inFlow(
        withRoute({ after: ["ada"], onlyIf: "args.late" }),
        stopOnNo
      ),
      again: said.mock.calls.length,
    }).toStrictEqual({
      added: [],
      moved: [],
      copied: [],
      said: Array.from({ length: 3 }, () => [
        "Nothing can run after “Route”",
        {
          description:
            "Every path ends the workflow. Leave one path open or move this step to the end.",
        },
      ]),
      freed: [["ada", "route", "halt", "refuse", "bo"]],
      last: [["route", "halt", "stop"]],
      byRule: [["route", "halt", "stop", "ada"]],
      again: 3,
    });
  });

  it("ends a delete made again as one that went through at once: its panel and question gone, focus on the canvas, and neither back on Undo", async () => {
    const shut = { field: false, asked: false };

    expect({
      still: await deletedAgain(["ada", "bo", "cy"]),
      gone: await deletedAgain(["bo", "cy"]),
      // Another step's panel, opened while it saves, stays.
      other: await deletedAgain(["ada", "bo", "cy"], async () => {
        await openStep("Cy");
      }),
    }).toMatchObject({
      still: {
        asked: true,
        after: { ...shut, focused: true },
        undone: shut,
      },
      gone: { asked: true, after: { ...shut, focused: true }, undone: shut },
      other: {
        asked: true,
        after: { field: true, asked: false },
        undone: { field: true, asked: false },
      },
    });
  });

  it("waits until a date and time just added to what starts it", async () => {
    const start = draftOf(3, ["hold"]);
    const { saved, store } = storeOf(start);
    const kind = async (label: string, value: string) => {
      const select = document.querySelector<HTMLSelectElement>(
        `select[aria-label='${label}']`
      );
      await act$(() => {
        if (select !== null) {
          select.value = value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={start}
        renderStarts={() => null}
        store={store}
        trigger={null}
      />
    );
    await act$(() => {
      document
        .querySelector<HTMLButtonElement>(
          "button[aria-label^='What starts it']"
        )
        ?.click();
    });
    await pressSaying("Add field");
    await kind("Kind of Field", "timestamp");
    await openStep("Hold");
    await kind("How it waits", "until");

    const last = documentOf(saved.at(-1)?.source ?? "{}");
    expect({ args: last.args, steps: last.steps }).toStrictEqual({
      args: { kind: "object", fields: { field: { kind: "timestamp" } } },
      steps: [{ id: "hold", type: "wait", until: { $expr: "args.field" } }],
    });
  });

  it("tells two steps a person gave one title apart on their cards, as everything that reads them does, and leaves each its own title to change", async () => {
    const titled = draftOf(4, ["ada", "bo"]);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={{
          ...titled,
          source: JSON.stringify({
            steps: ["ada", "bo"].map((id) => ({
              id,
              type: "wait",
              for: "1 minute",
              title: "Pause",
            })),
          }),
          diagram: {
            tasks: ["ada", "bo"].map((id, index) => ({
              ...task(id, index),
              label: "Pause",
            })),
          },
        }}
        store={storeOf(titled).store}
        trigger={null}
      />
    );
    const cards = drawn();
    await openStep("Pause 2");

    expect({
      cards,
      numbered: document
        .querySelector("[aria-label='Step'] h2")
        ?.textContent.includes("Pause 2"),
    }).toStrictEqual({ cards: ["Pause", "Pause 2"], numbered: false });
  });

  it("closes the open step as a link asks to test the draft on a run, Test then alone in its place", async () => {
    wideCanvas();
    const draft = draftOf(4, ["greet", "finished"]);
    const { store } = storeOf(draft);
    const Page = () => {
      const [ask, setAsk] = useState(noAsk);
      return (
        <>
          <button
            onClick={() => {
              setAsk({ ...noAsk, testRun: "run-1" });
            }}
            type="button"
          >
            Test in draft
          </button>
          <Tested
            ask={ask}
            catalog={new Map()}
            draft={draft}
            store={store}
            trigger={null}
            workflow="review"
          />
        </>
      );
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory(),
      context: { core: {} },
    });
    await shown(<RouterProvider router={router} />);
    await openStep("Greet");
    const before = panel() !== undefined;
    await pressSaying("Test in draft");

    expect({
      before,
      step: panel(),
      test: document.querySelectorAll("[data-slot='test-window']").length,
    }).toStrictEqual({ before: true, step: undefined, test: 1 });
  });

  it("offers Test alone in the bar before a version is live, and closes its window again", async () => {
    wideCanvas();
    const draft = draftOf(4, ["greet"]);
    const { warned } = await underBar({
      catalog: new Map(),
      draft,
      store: storeOf(draft).store,
      trigger: null,
      workflow: "review",
    });
    const before = {
      more: labelled("More run options"),
      expanded: labelled("Test")?.getAttribute("aria-expanded"),
    };
    await pressNamed("Test");
    const open = {
      window: testWindow() !== null,
      expanded: labelled("Test")?.getAttribute("aria-expanded"),
    };
    await pressNamed("Test");

    expect({ before, open, closed: testWindow() }).toStrictEqual({
      before: { more: null, expanded: "false" },
      open: { window: true, expanded: "true" },
      closed: null,
    });
    await expect(warned()).resolves.toStrictEqual([]);
  });

  it("tests the draft at a press once a version is live too, and runs that only from the menu beside it, which has focus back after", async () => {
    wideCanvas();
    const draft = draftOf(4, ["greet"]);
    const { warned } = await underBar({
      catalog: new Map(),
      draft,
      live: 3,
      store: storeOf(draft).store,
      trigger: null,
      workflow: "review",
    });
    await pressNamed("Test");
    const tested = { window: testWindow() !== null, dialog: dialog() };
    await pressNamed("Test");
    await act$(() => {
      labelled("More run options")?.focus();
      labelled("More run options")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    const offered = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ];
    await act$(() => {
      offered[0]?.click();
    });
    const words = dialog()?.textContent;
    await act$(() => {
      dialog()?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    });

    expect({
      tested,
      offered: offered.map(({ textContent }) => textContent),
      runs: words?.includes("Runs version 3 for real"),
      closed: dialog(),
      focused: document.activeElement === labelled("More run options"),
    }).toStrictEqual({
      tested: { window: true, dialog: null },
      offered: ["Run live versionRuns the published version for real"],
      runs: true,
      closed: null,
      focused: true,
    });
    await expect(warned()).resolves.toStrictEqual([]);
  });

  it("offers Test but not its live version while the workflow is paused, and says where to resume it", async () => {
    wideCanvas();
    const draft = draftOf(4, ["greet"]);
    const { warned } = await underBar({
      catalog: new Map(),
      draft,
      live: 3,
      paused: true,
      store: storeOf(draft).store,
      trigger: null,
      workflow: "review",
    });
    await act$(() => {
      labelled("More run options")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    const item = document.querySelector<HTMLElement>("[role='menuitem']");
    const offered = {
      words: item?.textContent,
      off: item?.getAttribute("aria-disabled"),
    };
    await act$(() => {
      item?.click();
    });
    const started = dialog();
    await pressNamed("Test");

    expect({ offered, started, tests: testWindow() !== null }).toStrictEqual({
      offered: {
        words: "Run live versionPaused. Resume it in Settings first.",
        off: "true",
      },
      started: null,
      tests: true,
    });
    await expect(warned()).resolves.toStrictEqual([]);
  });

  it.each([
    [undefined, "You can test once the draft has loaded."],
    ["Grasp is updating the draft…", "Grasp is updating the draft…"],
  ])(
    "never says Test can be tried while there is no draft to test: blocked by %s",
    async (blocked, why) => {
      await shown(<BarTest blocked={blocked} standing={null} />);
      await act$(() => {
        labelled("Test")?.focus();
      });

      expect({
        off: labelled("Test")?.getAttribute("aria-disabled"),
        why: tooltipOf(labelled("Test")),
      }).toStrictEqual({ off: "true", why });
    }
  );

  it.each([
    ["en", {}, "Test · Done"],
    ["es", spanish, "Probar · Listo"],
    ["nl", dutch, "Testen · Klaar"],
  ])(
    "names Test by the word it shows, then how the last test went, in %s",
    async (locale, messages, name) => {
      act(() => {
        i18n.loadAndActivate({ locale, messages });
      });
      const [word, status] = name.split(" · ");
      await shown(
        <BarTest standing={{ opened: false, going: false, status }} />
      );
      const button = document.querySelector("button");
      const read = {
        word: button?.textContent.trim(),
        name: button?.getAttribute("aria-label"),
      };
      act(() => {
        i18n.loadAndActivate({ locale: "en", messages: {} });
      });

      expect(read).toStrictEqual({ word, name });
    }
  );

  it("opens Test from another view once the canvas shows, docked and with focus in it", async () => {
    wideCanvas();
    const draft = draftOf(4, ["greet"]);
    await underBar({
      away: true,
      catalog: new Map(),
      draft,
      store: storeOf(draft).store,
      trigger: null,
      workflow: "review",
    });
    const before = testWindow();
    await pressNamed("Test");

    expect({
      before,
      focused: testWindow()?.contains(document.activeElement),
      sheet: dialog(),
    }).toStrictEqual({ before: null, focused: true, sheet: null });
  });

  it.each([
    { why: "Grasp changes the draft", passes: true, blocked: "Wait" },
    { why: "the draft has no drawing", passes: false, blocked: undefined },
  ])(
    "keeps Test in the bar, out of use, while $why",
    async ({ passes, blocked }) => {
      const draft = draftOf(4, ["greet"], passes);
      await underBar({
        blocked,
        catalog: new Map(),
        draft,
        store: storeOf(draft).store,
        trigger: null,
        workflow: "review",
      });
      await pressNamed("Test");

      expect({
        off: labelled("Test")?.getAttribute("aria-disabled"),
        opened: document.querySelector(
          "[data-slot='test-window'], [role='dialog']"
        ),
      }).toStrictEqual({ off: "true", opened: null });
    }
  );

  it("has Undo and Redo first on the one bar at the canvas's foot, out of use until there is something to undo, and by their keys too", async () => {
    const draft = draftOf(4, ["greet", "finished"]);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );
    const bar = labelled("Zoom in")?.closest("fieldset")?.parentElement;
    const names = [...(bar?.querySelectorAll("button") ?? [])].map((each) =>
      each.getAttribute("aria-label")
    );
    const off = () =>
      ["Undo", "Redo"].map(
        (name) => labelled(name)?.getAttribute("aria-disabled") === "true"
      );
    const before = off();
    await pressNamed("Add a step after Finished");
    await pick("Wait");
    const added = off();
    await pressZ({ metaKey: true });
    const undone = off();
    await pressZ({ metaKey: true, shiftKey: true });

    expect({ names, before, added, undone, redone: off() }).toStrictEqual({
      names: [
        "Undo",
        "Redo",
        "Find a step",
        "Fit to the screen",
        "Zoom out",
        "Zoom in",
      ],
      before: [true, true],
      added: [false, true],
      undone: [true, false],
      redone: [false, true],
    });
  });

  it("asks what each of two steps of one title gives back in a test under the name its card has", async () => {
    wideCanvas();
    const steps = ["ada", "bo"].map((id) => reads(id, "Review request"));
    const flow = createRootRoute({
      component: () => (
        <Tested
          catalog={new Map()}
          draft={{
            ...draftOf(4, []),
            source: JSON.stringify({ steps }),
            diagram: {
              tasks: steps.map(({ id, title }, index) =>
                named(id, index, title)
              ),
            },
          }}
          store={storeOf(draftOf(4, [])).store}
          trigger={null}
          workflow="review"
        />
      ),
    });
    const router = createRouter({
      routeTree: flow,
      history: createMemoryHistory(),
      // Nothing is asked of core until the test runs.
      context: { core: {} },
    });
    await shown(<RouterProvider router={router} />);
    await pressSaying("Test");
    const asked = document.querySelector("[data-slot='test-window']");

    expect({
      cards: drawn(),
      asked: asked?.textContent.match(/Review request(?: 2)?/gu),
    }).toStrictEqual({
      cards: ["Review request", "Review request 2"],
      asked: ["Review request", "Review request 2"],
    });
  });

  it("adds the step picked where a `+` was pressed, as the draft's next revision", async () => {
    const draft = draftOf(4, ["greet", "finished"]);
    const { saved, store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Finished");
    await pick("Wait");

    expect(
      saved.map(({ revision, source }) => [
        revision,
        [...stepIdsOf(documentOf(source))],
      ])
    ).toStrictEqual([[4, ["greet", "finished", "wait"]]]);
  });

  it("adds an app's action beside the steps it was picked between, though the draft changes while core describes it", async () => {
    const gate = Promise.withResolvers<null>();
    const start = draftOf(4, ["greet", "finished"]);
    const later = draftOf(5, ["new1", "new2", "greet", "finished"]);
    const { saved, store } = storeOf(later);
    const actions = mailActions(gate.promise);
    const flow = (now: WorkflowDraft) => (
      <WorkflowFlow
        actions={actions}
        catalog={new Map()}
        draft={now}
        store={store}
        trigger={null}
      />
    );
    await shown(flow(start));
    await pressNamed("Add a step after Finished");
    await pick("Microsoft 365");
    await pick("Sends a message");
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{flow(later)}</I18nProvider>);
    });
    await act$(() => {
      gate.resolve(null);
    });

    expect(
      saved.map(({ source }) => [...stepIdsOf(documentOf(source))])
    ).toStrictEqual([["new1", "new2", "greet", "finished", "sendMail"]]);
  });

  it("adds an app's action to a blank workflow, its binding and its step as one revision", async () => {
    const draft = draftOf(4, []);
    const { saved, store } = storeOf(draft);
    const actions = mailActions();
    await shown(
      <WorkflowFlow
        actions={actions}
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressSaying("Add the first step");
    await pick("Microsoft 365");
    await pick("Sends a message");

    expect(
      saved.map(({ revision, source }) => {
        const { bindings, steps } = documentOf(source);
        return { revision, bindings, steps };
      })
    ).toStrictEqual([
      {
        revision: 4,
        bindings: {
          connectors: {
            microsoft: {
              contract: "action/microsoft-365/abc",
              title: "Microsoft 365",
            },
          },
        },
        steps: [
          {
            id: "sendMail",
            type: "call",
            title: "Sends a message from a mailbox",
            connection: "microsoft",
            action: "users.sendMail",
            args: {},
          },
        ],
      },
    ]);
  });

  it("lets a rule ask about one detail an app answers, reading what it answers once for all the steps that call it", async () => {
    const base = draftOf(4, ["find", "again", "check"]);
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({
        ...documentOf(base.source),
        bindings: { connectors: { shop: { contract: "action/shop/abc" } } },
        steps: [
          getsOrder("find"),
          getsOrder("again"),
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          { id: "check", type: "if", condition: { $expr: "true" }, then: [] },
        ],
      }),
      diagram: {
        tasks: [
          { ...task("find", 0), kind: "call" },
          { ...task("again", 1), kind: "call" },
          { ...task("check", 2), kind: "if" },
        ],
      },
    };
    const asked: unknown[] = [];
    const actions: ActionSource = {
      seen: () => null,
      soulsSeen: () => null,
      souls: async () => await Promise.resolve([]),
      list: async () => await Promise.resolve({ actions: [], apps: [] }),
      functions: async () => await Promise.resolve([]),
      prepare: async () => await Promise.reject(new Error("Not asked here")),
      input: async (call) => {
        asked.push(call);
        return await Promise.resolve({
          input: {},
          output: {
            type: "object",
            properties: {
              reference: { type: "string" },
              total: { type: "number" },
            },
            required: ["reference", "total"],
          },
          readOnly: true,
        });
      },
    };
    const { saved, store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        actions={actions}
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await openStep("Check");
    await pressSaying("Add rule");
    const offered = [...document.querySelectorAll("[role='option']")].map(
      (option) => option.textContent
    );
    await pick("Total");

    expect({
      asked,
      offered,
      condition: saved.map(
        ({ source }) => stepRecordsOf(documentOf(source)).at(-1)?.condition
      ),
    }).toStrictEqual({
      asked: [{ contract: "action/shop/abc", action: "orders.get" }],
      offered: [
        "Reference",
        "Total",
        "Its whole result",
        "Reference",
        "Total",
        "Its whole result",
      ],
      condition: [{ $expr: "find.total > 0" }],
    });
  });

  it("keeps the last drawing while the draft's text doesn't read", async () => {
    const draft = draftOf(4, ["greet", "finished"]);
    const { store } = storeOf(draft);
    const flow = (now: WorkflowDraft) => (
      <WorkflowFlow
        catalog={new Map()}
        draft={now}
        store={store}
        trigger={null}
      />
    );
    await shown(flow(draft));
    await act$(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          {flow({ ...draftOf(5, [], false), source: '{ "steps": [' })}
        </I18nProvider>
      );
    });

    expect(card("Greet")).not.toBeNull();
  });

  it("says in each path's panel what is wrong with its own name and rule alone, a later path's too", async () => {
    const { step, drawn: choice } = pathsOf(["Small", "Medium", "Large"]);
    const base = draftOf(4, []);
    const later = "/steps/0/else/0";
    const wrong: [message: string, pointer: string][] = [
      ["Small's rule.", "/steps/0/condition"],
      ["Medium's rule.", `${later}/condition/$expr`],
      ["Medium's name.", `${later}/case`],
      ["Large's rule.", `${later}/else/0/condition`],
    ];
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({ ...documentOf(base.source), steps: [step] }),
      problems: wrong.map(([message, pointer]) => ({
        code: "definition.invalid",
        message,
        pointer,
        remedy: "Change it.",
      })),
      diagram: { tasks: [choice] },
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );
    const said: Record<string, string[]> = {};
    for (const name of ["Small", "Medium", "Large"]) {
      // oxlint-disable-next-line no-await-in-loop -- one panel after another
      await pressNamed(name);
      said[name] = wrong
        .map(([message]) => message)
        .filter((message) => panel()?.includes(message) === true);
    }

    expect(said).toStrictEqual({
      Small: ["Small's rule."],
      Medium: ["Medium's rule.", "Medium's name."],
      Large: ["Large's rule."],
    });
  });

  it("says in the panel of a path no run takes why, and in no other path's", async () => {
    const { step, drawn: choice } = pathsOf(
      ["Exception", "Standard", "Late"],
      undefined,
      ["args.days <= 45", "args.days <= 30", "args.days > 48"]
    );
    const draft: WorkflowDraft = {
      ...draftOf(4, []),
      source: JSON.stringify({
        args: { kind: "object", fields: { days: { kind: "number" } } },
        steps: [step],
      }),
      diagram: { tasks: [choice] },
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );
    const said: Record<string, string[]> = {};
    for (const name of ["Exception", "Standard", "Late"]) {
      // oxlint-disable-next-line no-await-in-loop -- one panel after another
      await pressNamed(name);
      said[name] = [
        "≤ 30 never runs after ≤ 45",
        "Paths are checked from top to bottom.",
      ].filter((words) => panel()?.includes(words) === true);
    }

    expect(said).toStrictEqual({
      Exception: [],
      Standard: [
        "≤ 30 never runs after ≤ 45",
        "Paths are checked from top to bottom.",
      ],
      Late: [],
    });
  });

  it("announces the moved path's own name (not the choice's title) only once the move saves", async () => {
    const { step, drawn: choice } = pathsOf(["Small", "Medium", "Large"]);
    const base = draftOf(4, []);
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({
        ...documentOf(base.source),
        steps: [{ ...step, title: "Limit" }],
      }),
      diagram: { tasks: [{ ...choice, label: "Limit" }] },
    };
    const results: string[] = [];
    for (const shouldRefuse of [true, false]) {
      const { store } = storeOf(draft);
      const gated: DraftStore = shouldRefuse
        ? {
            ...store,
            edit: async () => await Promise.reject(new Error("Offline")),
          }
        : store;
      // oxlint-disable-next-line no-await-in-loop -- first refused, then saved
      await shown(
        <WorkflowFlow
          catalog={new Map()}
          draft={draft}
          store={gated}
          trigger={null}
        />
      );
      // oxlint-disable-next-line no-await-in-loop -- first refused, then saved
      await chooseIn("More for Small", "Move down");
      // oxlint-disable-next-line no-await-in-loop -- first refused, then saved
      await settled();
      results.push(
        document.querySelector('output[aria-live="polite"]')?.textContent ?? ""
      );
      const mounted = root;
      // oxlint-disable-next-line no-await-in-loop -- clear first render before second
      await act$(() => {
        mounted?.unmount();
      });
      root = undefined;
      document.body.replaceChildren();
    }

    expect(results).toStrictEqual(["", "Small, path 2 of 3"]);
  });

  it("opens a choice under its own title, and asks there before a choice others read is deleted", async () => {
    const { step, drawn: choice } = pathsOf(["Small", "Large"]);
    const base = draftOf(4, []);
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({
        ...documentOf(base.source),
        steps: [step, reads("greet", "Greet", "smallWait")],
      }),
      diagram: {
        tasks: [
          { ...choice, label: "Choose a size" },
          named("greet", 1, "Greet"),
        ],
      },
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );
    await openStep("Choose a size");
    const name = document.querySelector(
      "[aria-label='Step'] h2 button"
    )?.textContent;
    await chooseIn("More actions", "Delete the whole branch");

    expect({
      name,
      asks: panel()?.includes("Other steps read this one"),
    }).toStrictEqual({ name: "Choose a size", asks: true });
  });

  it("deletes a choice's first path from its own menu, asking first where others read its steps, and leaves the choice", async () => {
    const { step, drawn: choice } = pathsOf(["Small", "Large"]);
    const base = draftOf(4, []);
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({
        ...documentOf(base.source),
        steps: [
          { ...step, title: "Choose a size", if: { $expr: "true" } },
          reads("greet", "Greet", "smallWait"),
        ],
      }),
      diagram: {
        tasks: [
          { ...choice, label: "Choose a size" },
          named("greet", 1, "Greet"),
        ],
      },
    };
    const { store, saved } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Small");
    await chooseIn("More actions", "Delete this path");
    const asked = {
      asks: panel()?.includes("Other steps read this one"),
      saved: saved.length,
    };
    await openStep("Choose a size");
    const wholeAsks = panel()?.includes("Other steps read this one");
    await pressNamed("Small");
    await act$(() => {
      [...document.querySelectorAll<HTMLElement>("button")]
        .find(({ textContent }) => textContent === "Delete anyway")
        ?.click();
    });

    expect({
      asked,
      wholeAsks,
      open: panel(),
      left: saved.map(({ source }) => documentOf(source).steps),
    }).toStrictEqual({
      asked: { asks: true, saved: 0 },
      wholeAsks: false,
      open: undefined,
      left: [
        [
          {
            ...pathsOf(["Large"]).step,
            id: "small",
            title: "Choose a size",
            if: { $expr: "true" },
          },
          reads("greet", "Greet", "smallWait"),
        ],
      ],
    });
  });

  it.each([
    ["an input", "call.missing_input", "/steps/1/args/subject"],
    ["a Soul at work", "workflow.teammate_unavailable", "/steps/1/teammate"],
  ])(
    "draws a step that still needs %s, says so on its card and above the canvas, and opens it",
    async (_, code, pointer) => {
      const draft = draftOf(4, ["greet", "send"]);
      const flow = createRootRoute({
        component: () => (
          <Tested
            catalog={new Map()}
            draft={{
              ...draft,
              problems: [
                { code, message: "It can't run yet.", pointer, remedy: "" },
              ],
            }}
            store={storeOf(draft).store}
            trigger={null}
            workflow="workflow-1"
          />
        ),
      });
      const router = createRouter({
        routeTree: flow,
        history: createMemoryHistory(),
        context: { core: {} },
      });
      await shown(<RouterProvider router={router} />);
      const above =
        "“Send” needs a few details before you can test or publish.";
      const said = document.body.textContent.includes(above);
      const cards = ["Greet", "Send"].map((name) =>
        card(name)?.textContent.includes("Fill in its details")
      );
      const tests = [...document.querySelectorAll("button")].filter((button) =>
        button.textContent.startsWith("Test")
      );
      await pressSaying("Fill in");

      expect({
        said,
        cards,
        tests: tests.length,
        open: card("Send")?.getAttribute("aria-pressed"),
        still: document.body.textContent.includes(above),
      }).toStrictEqual({
        said: true,
        cards: [false, true],
        tests: 1,
        open: "true",
        still: false,
      });
    }
  );

  it("keeps entered test samples mounted while a draft temporarily has problems and disables running until fixed", async () => {
    wideCanvas();
    const valid = {
      ...draftOf(4, ["greet", "send"]),
      source: JSON.stringify({
        args: { kind: "object", fields: { email: { kind: "string" } } },
        steps: [
          { id: "greet", type: "wait", for: "1 day" },
          { id: "send", type: "wait", for: "1 day" },
        ],
      }),
    };
    const broken = {
      ...valid,
      revision: 5,
      problems: [
        {
          code: "call.missing_input",
          message: "`send` needs `subject`.",
          pointer: "/steps/1/args/subject",
          remedy: "Give it a value, or one from an earlier step.",
        },
      ],
    };
    const fixed = { ...valid, revision: 6 };
    const Harness = () => {
      const [current, setCurrent] = useState(valid);
      return (
        <>
          <button
            onClick={() => {
              setCurrent(broken);
            }}
            type="button"
          >
            Break draft
          </button>
          <button
            onClick={() => {
              setCurrent(fixed);
            }}
            type="button"
          >
            Fix draft
          </button>
          <Tested
            catalog={new Map()}
            draft={current}
            store={storeOf(valid).store}
            trigger={null}
            workflow="workflow-1"
          />
        </>
      );
    };
    const flow = createRootRoute({ component: Harness });
    const router = createRouter({
      routeTree: flow,
      history: createMemoryHistory(),
      context: { core: {} },
    });
    await shown(<RouterProvider router={router} />);
    await pressSaying("Test");
    const fieldSelector = '[data-slot="test-window"] :is(input, textarea)';
    const emailField = document.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >(fieldSelector);
    await act$(() => {
      if (emailField !== null) {
        Reflect.getOwnPropertyDescriptor(
          Reflect.getPrototypeOf(emailField) ?? {},
          "value"
        )?.set?.call(emailField, "ada@acme.test");
        emailField.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });

    // Draft temporarily gains a problem: TestDraft stays mounted, disables Run, and notes why.
    await pressSaying("Break draft");
    const whileBroken = {
      stillOpen: document.querySelector('[data-slot="test-window"]') !== null,
      notReady: document.body.textContent.includes("Not ready to test"),
      runDisabled: [...document.querySelectorAll("button")].find((button) =>
        button.textContent.includes("Run test")
      )?.disabled,
      keptValue: document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        fieldSelector
      )?.value,
    };

    // Once fixed, Run re-enables with the entered sample still intact.
    await pressSaying("Fix draft");
    const afterFixed = {
      runDisabled: [...document.querySelectorAll("button")].find((button) =>
        button.textContent.includes("Run test")
      )?.disabled,
      keptValue: document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        fieldSelector
      )?.value,
    };

    expect({ whileBroken, afterFixed }).toStrictEqual({
      whileBroken: {
        stillOpen: true,
        notReady: true,
        runDisabled: true,
        keptValue: "ada@acme.test",
      },
      afterFixed: {
        runDisabled: false,
        keptValue: "ada@acme.test",
      },
    });
  });

  it("keeps a change the draft moved under, says so, and makes it again on the draft as it now is", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draftOf(5, ["first", "greet"]));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const said = document.body.textContent.includes(
      "The draft changed meanwhile"
    );
    await act$(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Try again")
        ?.click();
    });

    expect(said).toBeTruthy();
    expect(
      saved.map(({ revision, source }) => [
        revision,
        [...stepIdsOf(documentOf(source))],
      ])
    ).toStrictEqual([
      [4, ["greet", "wait"]],
      [5, ["first", "greet", "wait"]],
    ]);
  });

  it("shows a branch's new children and asks for a fresh edit when a delete conflicts", async () => {
    const { saved, store } = storeOf(branch(5, ["greet", "later"]));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={branch(4, ["greet"])}
        store={store}
        trigger={null}
      />
    );
    await act$(() => {
      document
        .querySelector('[aria-label="More for Route"]')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
        );
    });
    await act$(() => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "Delete")
        ?.click();
    });
    expect(saved.map(({ source }) => documentOf(source).steps)).toStrictEqual([
      [],
    ]);
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Try again")
        ?.click();
    });
    expect(saved).toHaveLength(1);
    expect(document.body.textContent).toContain(
      "Refresh to review the latest draft"
    );
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Refresh")
        ?.click();
    });
    expect(document.body.textContent).not.toContain(
      "The draft changed meanwhile"
    );
    expect(drawn()).toStrictEqual(["Route", "Greet", "Later"]);
  });

  it("offers no Try again for a change whose connection dropped, as it may have gone through", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft, new CoreDroppedError(undefined));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const buttons = new Set(
      [...document.querySelectorAll<HTMLButtonElement>("button")].map(
        ({ textContent }) => textContent
      )
    );

    expect({
      said: document.body.textContent.includes("It may have gone through"),
      tryAgain: buttons.has("Try again"),
      refresh: buttons.has("Refresh"),
      tries: saved.length,
    }).toStrictEqual({ said: true, tryAgain: false, refresh: true, tries: 1 });
  });

  it("undoes with its shortcut on the canvas, and not while another view of the page shows", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft);
    const flow = (away: boolean) => (
      <I18nProvider i18n={i18n}>
        <WorkflowFlow
          away={away}
          catalog={new Map()}
          draft={draft}
          store={store}
          trigger={null}
        />
      </I18nProvider>
    );
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const undo = async (): Promise<void> => {
      await act$(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", metaKey: true })
        );
      });
    };
    await act$(() => {
      root?.render(flow(true));
    });
    await undo();
    const away = saved.length;
    await act$(() => {
      root?.render(flow(false));
    });
    await undo();

    expect({ away, back: saved.length }).toStrictEqual({ away: 1, back: 2 });
  });

  it("undoes nothing while a panel takes the card in the canvas's place, focus on nothing, and undoes again once it closes", async () => {
    // A chat docked beside the page on a laptop's window: the card 766px across.
    vi.stubGlobal("innerWidth", 1440);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 766, height: 800 })
    );
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft);
    const page = (runs: boolean) => (
      <PageWithPanel>
        <WorkflowFlow
          catalog={new Map()}
          draft={draft}
          store={store}
          trigger={null}
        />
        <PagePanel byRequest label="Runs" open={runs}>
          <aside aria-label="Runs">
            <button type="button">All runs</button>
          </aside>
        </PagePanel>
      </PageWithPanel>
    );
    await shown(page(false));
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const steps = drawn();
    const undo = async (): Promise<void> => {
      await act$(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", metaKey: true })
        );
      });
    };
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{page(true)}</I18nProvider>);
    });
    const inCard =
      document.querySelector("[data-slot='app-shell-page-in-card']") !== null;
    await undo();
    const away = { saved: saved.length, steps: drawn() };
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{page(false)}</I18nProvider>);
    });
    await undo();

    expect({ inCard, away, back: saved.length }).toStrictEqual({
      inCard: true,
      away: { saved: 1, steps },
      back: 2,
    });
  });

  it("moves a step dropped on another, and leaves one that reads it where it is, naming both, a step in a branch too", async () => {
    const notes = "Read the notes";
    const update = "Write the update";
    const budget = "Check the budget";
    const base = draftOf(2, ["notes"]);
    const draft: WorkflowDraft = {
      ...base,
      source: JSON.stringify({
        ...documentOf(base.source),
        steps: [
          reads("notes", notes),
          reads("update", update, "notes"),
          reads("budget", budget),
          {
            id: "large",
            title: "Is it large?",
            type: "if",
            condition: { $expr: "true" },
            // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
            then: [reads("log", "Log the order", "budget")],
          },
        ],
      }),
      diagram: {
        tasks: [
          named("notes", 0, notes),
          named("update", 1, update),
          named("budget", 2, budget),
          {
            ...named("large", 3, "Is it large?"),
            kind: "if",
            scopes: [
              {
                kind: "then",
                name: null,
                guarded: false,
                tasks: [
                  {
                    ...named("log", 0, "Log the order"),
                    pointer: "/steps/3/then/0",
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const { saved, store } = storeOf(draft);
    const said = vi.spyOn(toast, "warning");
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await dropped(update, notes);
    await dropped("Is it large?", budget);
    const refused = {
      saved: saved.length,
      drawn: drawn().slice(0, 3),
      said: said.mock.calls.map((call): unknown => call[0]),
    };
    await dropped(budget, update);

    expect({
      refused,
      order: saved.map(({ source }) => [...stepIdsOf(documentOf(source))]),
      said: said.mock.calls.length,
    }).toStrictEqual({
      refused: {
        saved: 0,
        drawn: [notes, update, budget],
        said: [
          "“Write the update” has to come after “Read the notes”",
          "“Log the order” has to come after “Check the budget”",
        ],
      },
      order: [["notes", "budget", "update", "large", "log"]],
      said: 2,
    });
  });

  it("puts what follows under Yes with the rule just typed in the same press, on a branch or an approval, never under one someone else wrote meanwhile", async () => {
    const branched = draftAfter({
      type: "if",
      condition: rule("a"),
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: [],
    });
    const asked = draftAfter({
      type: "decide",
      decision: "approval",
      recipients: ["role:admin"],
      prompt: "Can it go ahead?",
      input: {},
      if: rule("a"),
    });
    const typed = 'args.customer == "b"';
    const yes = "first?.timedOut === false && first.approved";

    expect({
      branch: await seen(branched, "Run only on Yes"),
      approval: await seen(asked, "Run only after a yes"),
      theirs: await seen(
        branched,
        "Run only on Yes",
        { condition: rule("theirs") },
        "Keep the newest"
      ),
      mine: await seen(
        branched,
        "Run only on Yes",
        { condition: rule("theirs") },
        "Use what I typed"
      ),
    }).toStrictEqual({
      branch: {
        said: [[]],
        steps: [
          [
            ["first", typed, 0],
            ["send", undefined, undefined],
          ],
          [["first", typed, 1]],
        ],
      },
      approval: {
        said: [[]],
        steps: [
          [
            ["first", typed, undefined],
            ["send", undefined, undefined],
          ],
          [
            ["first", typed, undefined],
            ["approved", yes, 1],
          ],
        ],
      },
      // It waits for what its builder says of the rule. Theirs kept, nothing
      // moves under a rule they hadn't seen, and they are told; their own
      // put back, it moves under that.
      theirs: {
        said: [
          ["changed while you were typing"],
          ["The draft changed meanwhile"],
        ],
        steps: [
          [
            ["first", typed, 0],
            ["send", undefined, undefined],
          ],
        ],
      },
      mine: {
        said: [["changed while you were typing"], []],
        steps: [
          [
            ["first", typed, 0],
            ["send", undefined, undefined],
          ],
          [
            ["first", typed, 0],
            ["send", undefined, undefined],
          ],
          [["first", typed, 1]],
        ],
      },
    });
  });

  it("changes nothing while Grasp's chat changes the draft, and says so", async () => {
    const draft = draftOf(4, ["greet"]);
    await shown(
      <WorkflowFlow
        busy
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );

    expect({
      said: document.body.textContent.includes("Grasp is updating the draft…"),
      add: document.querySelector<HTMLButtonElement>(
        "button[aria-label='Add a step after Greet']"
      )?.disabled,
    }).toStrictEqual({ said: true, add: true });
  });

  describe("Escape, with a step's panel open", () => {
    it("pressed in the panel closes it and gives focus back to its step", async () => {
      await greetOpened();
      await act$(() => {
        panelMenu()?.focus();
      });
      const from = document.activeElement === panelMenu();
      await escapeOn(document.activeElement);

      expect({
        from,
        panel: panel(),
        focused: document.activeElement === card("Greet"),
      }).toStrictEqual({ from: true, panel: undefined, focused: true });
    });

    it("pressed on the open step's card closes it, focus staying on the step", async () => {
      await greetOpened();
      await escapeOn(card("Greet"));

      expect({
        panel: panel(),
        focused: document.activeElement === card("Greet"),
      }).toStrictEqual({ panel: undefined, focused: true });
    });

    it("pressed outside the canvas stays that place's: not taken, the panel open", async () => {
      await greetOpened();
      const elsewhere = document.createElement("input");
      document.body.append(elsewhere);
      elsewhere.focus();
      const taken = await escapeOn(elsewhere);

      expect({ taken, panel: panel() !== undefined }).toStrictEqual({
        taken: false,
        panel: true,
      });
    });
  });

  it("draws nothing while the draft has never passed, and says why, with no word of an earlier drawing", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet"], false)}
        trigger={null}
      />
    );

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes("The draft doesn't pass yet"),
      earlier: document.body.textContent.includes("as they last passed"),
    }).toStrictEqual({ drawn: [], said: true, earlier: false });
  });

  it("keeps drawing the draft as it last passed once it doesn't, and says so", async () => {
    const draft = draftOf(2, ["greet"]);
    const { store } = storeOf(draft);
    const invalid = {
      ...draftOf(3, ["greet", "later"], false),
      source: JSON.stringify({
        ...documentOf(draft.source),
        returns: { kind: "__proto__" },
        steps: [{ id: "greet", type: "constructor" }],
      }),
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await act$(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <WorkflowFlow
            catalog={new Map()}
            draft={invalid}
            store={store}
            trigger={null}
          />
        </I18nProvider>
      );
    });

    await act$(() => {
      card("Greet")?.click();
    });
    expect(panel()).toContain("Read only");
    expect(panel()).toContain("What it does1 minute");
    expect(document.body.textContent).toContain("Returns a value");
    expect({
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft doesn't pass yet: ask Grasp in the chat to fix it. Its steps show as they last passed."
      ),
    }).toStrictEqual({ drawn: ["Greet"], said: true });
  });

  it("says a draft whose live version is outdated starts from an empty workflow", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={{ ...draftOf(0, []), outdated: "starter" }}
        trigger={null}
      />
    );

    expect(
      document.body.textContent.includes(
        "The live workflow was published with an older version of Grasp, so this draft starts empty."
      )
    ).toBeTruthy();
  });

  it("says nothing of an older Grasp for a draft without the field", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet"])}
        trigger={null}
      />
    );

    expect(document.body.textContent).not.toContain("older version of Grasp");
  });

  it("draws its builders the live version while the draft has never passed, and says so", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet", "later"], false)}
        live={{ version: 1, diagram: { tasks: [task("greet", 0)] } }}
        trigger={null}
      />
    );

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft doesn't pass yet: ask Grasp in the chat to fix it. Its live version shows meanwhile."
      ),
    }).toStrictEqual({ drawn: ["Greet"], said: true });
  });

  it("says a draft whose check couldn't run wasn't checked, and draws it once a check again passes", async () => {
    const passing = draftOf(2, ["greet", "later"]);
    const unchecked: WorkflowDraft = {
      ...passing,
      diagram: null,
      problems: [
        {
          code: "definition.unchecked",
          message:
            "Saved, but not checked yet: the check couldn't run just now.",
          pointer: "",
          remedy: "Read the draft again in a moment to check it.",
        },
      ],
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={unchecked}
        live={{ version: 1, diagram: { tasks: [task("greet", 0)] } }}
        store={storeOf(passing).store}
        trigger={null}
      />
    );
    const before = {
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft couldn't be checked just now. Its live version shows meanwhile."
      ),
      blamed: document.body.textContent.includes("ask Grasp in the chat"),
    };
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent === "Check again")
        ?.click();
    });

    expect({
      before,
      after: {
        drawn: drawn(),
        said: document.body.textContent.includes("couldn't be checked"),
      },
    }).toStrictEqual({
      before: { drawn: ["Greet"], said: true, blamed: false },
      after: { drawn: ["Greet", "Later"], said: false },
    });
  });

  it("draws someone who uses it the live version, and opens a step to read, with no fields", async () => {
    const live: WorkflowPublishedDiagram = {
      version: 3,
      diagram: { tasks: [task("greet", 0), task("finished", 1)] },
    };
    await shown(<LiveFlow catalog={new Map()} published={live} />);
    await act$(() => {
      card("Finished")?.click();
    });

    expect({
      drawn: drawn(),
      opened: panel()?.includes("What it does1 minute"),
      fields: document.querySelectorAll(
        "[aria-label='Step'] input, [aria-label='Step'] textarea, [aria-label='Step'] select"
      ).length,
      rows: rows().length,
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      opened: true,
      fields: 0,
      rows: 0,
    });
  });

  it("shows who only reads it each path of a choice as that alone, never the paths after it, and when the choice runs on the choice itself", async () => {
    await shown(
      <LiveFlow
        catalog={new Map()}
        published={{
          version: 3,
          diagram: {
            tasks: [
              {
                ...pathsOf(["Small", "Medium", "Large"]).drawn,
                label: "Choose a size",
                guarded: true,
              },
            ],
          },
        }}
      />
    );
    const guard = "Only if its condition holds";
    const said: Record<string, string[]> = {};
    for (const name of ["Small", "Medium", "Large"]) {
      // oxlint-disable-next-line no-await-in-loop -- one panel after another
      await pressNamed(name);
      said[name] = ["Small", "Medium", "Large", "No steps", guard].filter(
        (each) => panel()?.includes(each) === true
      );
    }
    await openStep("Choose a size");

    expect({ ...said, choice: panel()?.includes(guard) }).toStrictEqual({
      choice: true,
      Small: ["Small"],
      Medium: ["Medium"],
      Large: ["Large"],
    });
  });

  it("heads a step's panel with the app it acts in: its mark and its name, in place of the kind", async () => {
    const send: DiagramTask = {
      ...task("send", 0),
      kind: "call",
      detail: "mail · send",
      app: { kind: "connection", source: "native", id: "microsoft" },
    };
    const microsoft: CatalogEntry = {
      source: "native",
      id: "microsoft",
      name: "Microsoft 365",
      categories: [],
      toolCount: null,
      logo: null,
      group: "Other",
      auth: "managed",
    };
    await shown(
      <LiveFlow
        catalog={catalogOf([microsoft])}
        published={{ version: 1, diagram: { tasks: [send] } }}
      />
    );
    await act$(() => {
      card("Send")?.click();
    });
    const head = document.querySelector(
      "[aria-label='Step'] h2"
    )?.previousElementSibling;

    expect({
      kind: head?.children[1]?.textContent,
      mark:
        head?.querySelector(
          'img[src*="/connectors/microsoft-365/logo.png"]'
        ) !== null,
      does: panel()?.includes("What it doesmail · send"),
    }).toStrictEqual({ kind: "Microsoft 365", mark: true, does: true });
  });
});
