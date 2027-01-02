// @vitest-environment happy-dom
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowStartForm,
  WorkflowStartPeople,
} from "@grasp-os/shared/workflow-resources";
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
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CoreDroppedError } from "../core/core-dropped-error.ts";
import { RunButton } from "./run-control.tsx";

// Starting a workflow by hand from its page, against core's RPC as the
// page reaches it, faked: an independent workflow starts at the version
// core named, with exactly the input its form makes, under one key per
// input sent (the same input again after a lost answer, the same key);
// whom a person field may name is read only as Run opens on one, never as
// the page loads; a field it can't send stops the start before core is asked; one core
// gives no version for has no Run. A start form core can't give
// says why there is no Run; a start refused for an unapproved binding
// says what to do and leads to where it is approved. Once one started, Enter
// starts nothing more; while the workflow is paused nothing starts, and the
// button and an open dialog say so.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const form: WorkflowStartForm = {
  version: 3,
  args: {
    type: "object",
    properties: { who: { type: "string" }, times: { type: "integer" } },
    required: ["times", "who"],
    additionalProperties: false,
  },
};

/** What was typed as Ada and 2, as the open dialog still holds it. */
const typed = (): string[] =>
  [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '[role="dialog"] :is(input, textarea)'
    ),
  ]
    .map(({ value }) => value)
    .filter((value) => ["Ada", "2"].includes(value));

/** The open dialog's field for a text. */
const who = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    '[role="dialog"] textarea:not([aria-hidden])'
  );

/** Submits the open form as Enter in one of its fields does, whatever its button is now. */
const enter = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector("[role='dialog'] form")
      ?.dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true })
      );
    await settled();
  });
};

/** What a read of the page waits for before it answers. */
let pageHeld: Promise<unknown> = Promise.resolve();

/** What a start waits for before core answers it. */
let startHeld: Promise<unknown> = Promise.resolve();

/**
 * `page` shown with core faked, its start form `given` or refused with it,
 * whom a person field may name `people`, and its starts and the reads of
 * those people refused, one each, with `refusals` and `peopleRefusals`
 * while any are left: what core was asked to start, the
 * key of each start it was asked, and how often it was asked whom a
 * person field may name.
 */
const shown = async (
  page: () => ReactNode,
  given: WorkflowStartForm | Error | (() => WorkflowStartForm),
  refusals: Error[] = [],
  people: WorkflowStartPeople | null = null,
  peopleRefusals: Error[] = []
) => {
  const asked: Record<string, unknown>[] = [];
  const keys: string[] = [];
  const peopleRead = { times: 0 };
  const workflowResources = {
    startForm: async () => {
      await Promise.resolve();
      if (given instanceof Error) {
        throw given;
      }
      return typeof given === "function" ? given() : given;
    },
    startPeople: async () => {
      await Promise.resolve();
      peopleRead.times += 1;
      const refusal = peopleRefusals.shift();
      if (refusal !== undefined) {
        throw refusal;
      }
      return people;
    },
    start: async (
      workflow: string,
      start: { expected: number; args: unknown; key: string }
    ) => {
      keys.push(start.key);
      await startHeld;
      const refusal = refusals.shift();
      if (refusal !== undefined) {
        throw refusal;
      }
      asked.push({
        workflow,
        expected: start.expected,
        input: start.args,
        keyed: start.key.length > 0,
      });
      return { id: "run-1" };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: async () => {
      await pageHeld;
    },
    component: page,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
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
  return { asked, keys, peopleRead };
};

/**
 * A button's words, as shown: a Damsko Button that says how its press went
 * stacks its words over the words for each state, in one cell, the words
 * first; the others are what it keeps for its width.
 */
const shownWords = (each: Element): string =>
  (
    each.querySelector(
      "[data-slot=button-content] > span:first-child:not(:only-child)"
    ) ?? each
  ).textContent.trim();

/** The button whose text is `text`. */
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => shownWords(each) === text
  );

/** The buttons that open a person's choices, one a field, in order. */
const choiceButtons = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(
    '[data-slot="combobox"] button[aria-label="Show the choices"]'
  ),
];

/** Empties the words of the `at`th person field, as a person deletes them. */
const empty = async (at: number): Promise<void> => {
  const field = document.querySelectorAll<HTMLInputElement>(
    '[data-slot="combobox"] input'
  )[at];
  await act(async () => {
    if (field !== undefined) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, "");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settled();
  });
};

/** The headings of the open list's groups, in order. */
const groupHeadings = (): string[] =>
  [...document.querySelectorAll('[role="group"]')].map((group) => {
    const by = group.getAttribute("aria-labelledby");
    return by === null
      ? ""
      : (document.querySelector(`#${by}`)?.textContent.trim() ?? "");
  });

/** Clicks `element`, and lets what it does settle. */
const click = async (
  element: HTMLElement | null | undefined
): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to click");
  }
  await act(async () => {
    element.click();
    await settled();
  });
};

/** Presses the button whose text is `text`, and lets what it does settle. */
const press = async (text: string): Promise<void> => {
  await act(async () => {
    button(text)?.click();
    await settled();
  });
};

/** A label's words, without the mark a required field's label carries. */
const wordsOf = (label: HTMLLabelElement): string =>
  [...label.childNodes]
    .filter(
      (node) =>
        !(node instanceof HTMLElement && node.dataset.slot === "required-mark")
    )
    .map((node) => node.textContent)
    .join("")
    .trim();

/** Types `value` into the field labelled `label`. */
const type = async (label: string, value: string): Promise<void> => {
  const labelled = [...document.querySelectorAll("label")].find(
    (each) => wordsOf(each) === label
  );
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `#${CSS.escape(labelled?.htmlFor ?? "")}`
  );
  await act(async () => {
    if (field !== null) {
      const prototype: unknown = Object.getPrototypeOf(field);
      if (typeof prototype === "object" && prototype !== null) {
        Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
          field,
          value
        );
      }
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settled();
  });
};

/** Picks the option of the open list whose text is `text`. */
const choose = async (text: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((each) => each.textContent.trim().endsWith(text))
      ?.click();
    await settled();
  });
};

/** What a screen reader calls `control`: a label it is wired to before its own. */
const nameOf = (control: Element): string => {
  const wired = control.getAttribute("aria-labelledby")?.split(" ") ?? [];
  const words = wired.map(
    (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
  );
  return words.join(" ").trim() || (control.getAttribute("aria-label") ?? "");
};

/** Sets `control`, or the one a selector finds, to `value`, as a person types or picks it. */
const set = async (
  control: string | Element | undefined,
  value: string
): Promise<void> => {
  const field =
    typeof control === "string" ? document.querySelector(control) : control;
  if (field === null || field === undefined) {
    throw new TypeError("No control to set");
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Reflect.getPrototypeOf(field) ?? {},
      "value"
    )?.set?.call(field, value);
    const event = field instanceof HTMLSelectElement ? "change" : "input";
    field.dispatchEvent(new Event(event, { bubbles: true }));
    await settled();
  });
};

/** Types `value` as the day called `name`, and leaves it, as a person does. */
const typeDay = async (name: string, value: string): Promise<void> => {
  const field = [
    ...document.querySelectorAll('[data-slot="date-picker"] input'),
  ].find((each) => nameOf(each) === name);
  await set(field, value);
  await act(async () => {
    field?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await settled();
  });
};

/** What the dialog says now. */
const said = (): string => document.body.textContent;

/** The button a screen reader finds by the name `name`: its text, or its label. */
const named = (name: string): HTMLButtonElement | null =>
  button(name) ??
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

/** Run on a page where someone pauses the workflow and resumes it, paused at first. */
const PausedPage = () => {
  const [paused, setPaused] = useState(true);
  return (
    <>
      <button
        onClick={() => {
          setPaused(!paused);
        }}
        type="button"
      >
        Pause or resume
      </button>
      <RunButton
        live={3}
        name="Invoice review"
        paused={paused}
        workflow="workflow-1"
      />
    </>
  );
};

describe("starting a workflow by hand", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says which workflow it starts, and starts it at core's version with exactly the input its form makes, after a field it can't send", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      form
    );
    await press("Run");
    const dialog = document.querySelector('[role="dialog"]');
    const described = document.querySelector(
      `#${CSS.escape(dialog?.getAttribute("aria-describedby") ?? "")}`
    )?.textContent;
    await type("Who", "Ada");
    await type("Times", "two");
    await press("Start the run");
    const refused = { asked: asked.length, said: said() };
    await type("Times", "2");
    await press("Start the run");

    expect(dialog === null ? "" : nameOf(dialog)).toBe("Start a run");
    expect(described).toBe(
      "Invoice review Runs version 3 for real, as you, with what you fill in here."
    );
    expect({
      refusedAsked: refused.asked,
      refusedSaid: refused.said.includes("Type a number."),
      asked,
      started: said().includes("The run started."),
    }).toStrictEqual({
      refusedAsked: 0,
      refusedSaid: true,
      asked: [
        {
          workflow: "workflow-1",
          expected: 3,
          input: { who: "Ada", times: 2 },
          keyed: true,
        },
      ],
      started: true,
    });
  });

  it("says the run started without waiting for the page to be read again", async () => {
    await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      form
    );
    await press("Run");
    await type("Who", "Ada");
    await type("Times", "2");
    pageHeld = Promise.withResolvers<never>().promise;
    await press("Start the run");
    pageHeld = Promise.resolve();

    expect(said()).toContain("The run started.");
  });

  it("starts at nothing made up, sends a No and a 0 that were chosen, and leaves out what was not", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            count: { type: "number" },
            paid: { type: "boolean" },
            urgent: { type: "boolean" },
          },
          required: ["count"],
        },
      }
    );
    await press("Run");
    await type("Count", "0");
    // Of two that may be left out, one is given: a No until it is turned on.
    await press("Paid");
    await press("Start the run");

    expect(asked.map(({ input }) => input)).toStrictEqual([
      { count: 0, paid: false },
    ]);
  });

  it("lets an optional fixed literal field be added and removed again", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            count: { type: "number" },
            priority: { const: "urgent" },
          },
          required: ["count"],
        },
      }
    );
    await press("Run");
    await type("Count", "1");
    await press("Priority");
    const addedText = said();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Remove Priority"]'
        )
        ?.click();
      await settled();
    });
    const canReAdd = button("Priority") !== undefined;
    await press("Start the run");

    expect({
      showsValue: addedText.includes("urgent"),
      canReAdd,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      showsValue: true,
      canReAdd: true,
      asked: [{ count: 1 }],
    });
  });

  it("asks for an input that nests part by part, marks what is missing before core is asked, and sends exactly what was filled in", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            order: {
              type: "object",
              properties: {
                amount: { type: "integer" },
                paid: { type: "boolean" },
                note: { type: "string" },
              },
              required: ["amount", "paid"],
            },
          },
          required: ["order"],
        },
      }
    );
    await press("Run");
    await press("Start the run");
    const refused = { asked: asked.length, said: said() };
    await type("Amount", "0");
    await press("Start the run");

    expect(refused.said).toContain("Fill this in.");
    expect({
      refused: refused.asked,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      refused: 0,
      asked: [{ order: { amount: 0, paid: false } }],
    });
  });

  it("has a person picked from a search, never typed, for a field that takes one: a person, a team or a role, read only once Run opens", async () => {
    const { asked, peopleRead } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            approver: { type: "string", "x-grasp-value": { kind: "person" } },
            watcher: { type: "string", "x-grasp-value": { kind: "person" } },
          },
          required: ["approver"],
          additionalProperties: false,
        },
      },
      [],
      {
        people: [{ id: "user-ada", name: "Ada Lovelace" }],
        teams: [{ id: "team-finance", name: "Finance" }],
      }
    );
    // The page loaded: nobody read yet.
    const readOnLoad = peopleRead.times;
    await press("Run");
    await press("Start the run");
    const unpicked = {
      asked: asked.length,
      said: said().includes("Choose a person or team."),
    };
    const [approver, watcher] = choiceButtons();
    await click(approver);
    const offered = [...document.querySelectorAll('[role="option"]')].map(
      (each) => each.textContent.trim()
    );
    const headings = groupHeadings();
    await choose("Everyone with the Admin role");
    await click(approver);
    await choose("Ada Lovelace");
    // An optional one picked by mistake is cleared again by emptying its
    // words.
    await click(watcher);
    await choose("Finance");
    await empty(1);
    await press("Start the run");

    expect({
      readOnLoad,
      read: peopleRead.times,
      unpicked,
      offered,
      headings,
      asked,
    }).toStrictEqual({
      readOnLoad: 0,
      read: 1,
      unpicked: { asked: 0, said: true },
      offered: [
        "Ada Lovelace",
        "Finance",
        "Everyone with the Admin role",
        "Everyone with the Builder role",
        "Everyone with the User role",
      ],
      headings: ["People", "Teams", "Roles"],
      asked: [
        {
          workflow: "workflow-1",
          expected: 3,
          input: { approver: "person:user-ada" },
          keyed: true,
        },
      ],
    });
  });

  it("searches for a person beside a list too, and sends the two together", async () => {
    const { asked, peopleRead } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            approver: { type: "string", "x-grasp-value": { kind: "person" } },
            lines: {
              type: "array",
              items: {
                type: "object",
                properties: { amount: { type: "number" } },
                required: ["amount"],
              },
            },
          },
          required: ["approver", "lines"],
        },
      },
      [],
      { people: [{ id: "user-ada", name: "Ada Lovelace" }], teams: [] }
    );
    await press("Run");
    await press("Add item");
    await type("Amount", "12.5");
    await press("Start the run");
    const unpicked = {
      asked: asked.length,
      said: said().includes("Choose a person or team."),
    };
    await click(choiceButtons()[0]);
    await choose("Ada Lovelace");
    await press("Start the run");

    expect({
      read: peopleRead.times,
      unpicked,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      read: 1,
      unpicked: { asked: 0, said: true },
      asked: [{ approver: "person:user-ada", lines: [{ amount: 12.5 }] }],
    });
  });

  it("has the people of a list and of a group in it picked too, read once as Run opens, and sends each where it was picked", async () => {
    const person = { type: "string", "x-grasp-value": { kind: "person" } };
    const { asked, peopleRead } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            reviewers: { type: "array", items: person },
            order: {
              type: "object",
              properties: { owner: person },
              required: ["owner"],
            },
          },
          required: ["reviewers", "order"],
        },
      },
      [],
      {
        people: [{ id: "user-ada", name: "Ada Lovelace" }],
        teams: [{ id: "team-finance", name: "Finance" }],
      }
    );
    const readOnLoad = peopleRead.times;
    await press("Run");
    await press("Add item");
    await press("Add item");
    const [first, second, owner] = choiceButtons();
    await click(first);
    await choose("Ada Lovelace");
    await click(second);
    await choose("Everyone with the Admin role");
    await press("Start the run");
    const unpicked = {
      asked: asked.length,
      said: said().includes("Choose a person or team."),
    };
    await click(owner);
    await choose("Finance");
    await press("Start the run");

    expect({
      reads: [readOnLoad, peopleRead.times],
      unpicked,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      reads: [0, 1],
      unpicked: { asked: 0, said: true },
      asked: [
        {
          reviewers: ["person:user-ada", "role:admin"],
          order: { owner: "team:team-finance" },
        },
      ],
    });
  });

  it("still offers roles when people's names can't be read, and Try again names them with everything filled in kept", async () => {
    const { asked, peopleRead } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            subject: { type: "string" },
            approver: { type: "string", "x-grasp-value": { kind: "person" } },
            watcher: { type: "string", "x-grasp-value": { kind: "person" } },
          },
          required: ["subject", "approver", "watcher"],
        },
      },
      [],
      { people: [{ id: "user-ada", name: "Ada Lovelace" }], teams: [] },
      [new CoreDroppedError(new Error("socket closed"))]
    );
    const failed =
      "Grasp couldn't read people's names just now. You can still choose a role.";
    await press("Run");
    const before = said().includes(failed);
    await type("Subject", "Weekly report");
    await click(choiceButtons()[0]);
    await choose("Everyone with the Admin role");
    await press("Try again");
    const after = { said: said().includes(failed), asked: asked.length };
    await click(choiceButtons()[1]);
    await choose("Ada Lovelace");
    await press("Start the run");

    expect({
      before,
      after,
      reads: peopleRead.times,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      before: true,
      after: { said: false, asked: 0 },
      reads: 2,
      asked: [
        {
          subject: "Weekly report",
          approver: "role:admin",
          watcher: "person:user-ada",
        },
      ],
    });
  });

  it("says beside its field what is wrong with an address, and asks for a day again once it is cleared", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            contact: { type: "string", format: "email" },
            due: { type: "string", format: "date" },
          },
          required: ["contact", "due"],
        },
      }
    );
    await press("Run");
    await type("Contact", "nobody");
    await typeDay("Due", "3/4/2026");
    await press("Start the run");
    const address = said().includes("Type an email address.");
    await type("Contact", "ada@acme.test");
    await typeDay("Due", "");
    await press("Start the run");
    const cleared = {
      asked: asked.length,
      said: said().includes("Fill this in."),
    };
    await typeDay("Due", "3/5/2026");
    await press("Start the run");

    expect({
      address,
      cleared,
      asked: asked.map(({ input }) => input),
    }).toStrictEqual({
      address: true,
      cleared: { asked: 0, said: true },
      asked: [{ contact: "ada@acme.test", due: "2026-03-05" }],
    });
  });

  it("takes money as an amount and a currency, sent in that currency's smallest unit, and one of a few choices, with none made for the person", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            total: {
              type: "object",
              properties: {
                minorUnits: { type: "integer" },
                currency: { type: "string", pattern: "^[A-Z]{3}$" },
              },
              required: ["minorUnits", "currency"],
              additionalProperties: false,
              "x-grasp-value": { kind: "money" },
            },
            tone: { type: "string", enum: ["warm", "formal"] },
          },
          required: ["total", "tone"],
        },
      }
    );
    const amount = 'input[aria-label="Amount"]';
    const currency = 'input[aria-label="Currency"]';
    const wrongAmount = "Type an amount, such as 100.00, and a currency";
    await press("Run");
    const fields = said();
    await press("Start the run");
    const blank = said().includes(wrongAmount);
    await set(amount, "1234.5");
    await set(currency, "eur");
    await press("Start the run");
    const unchosen = {
      asked: asked.length,
      said: said().includes("Fill this in."),
    };
    await set("select", "formal");
    await press("Start the run");
    // The yen has no smaller unit: a half of one is refused, never rounded.
    await set(currency, "JPY");
    await press("Start the run");
    const half = { asked: asked.length, said: said().includes(wrongAmount) };
    await set(amount, "1234");
    await press("Start the run");

    expect(fields).not.toContain("Minor units");
    expect({ blank, unchosen, half }).toStrictEqual({
      blank: true,
      unchosen: { asked: 0, said: true },
      half: { asked: 1, said: true },
    });
    expect(asked.map(({ input }) => input)).toStrictEqual([
      { total: { minorUnits: 123_450, currency: "EUR" }, tone: "formal" },
      { total: { minorUnits: 1234, currency: "JPY" }, tone: "formal" },
    ]);
  });

  it("has a moment a workflow waits for picked as a day and a time, sent as the milliseconds they are here, and asked for again once cleared", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            startsAt: {
              type: "integer",
              "x-grasp-value": { kind: "timestamp" },
            },
            // Kept as text, as before: only the mark makes it a number.
            endsAt: { type: "string", format: "date-time" },
          },
          required: ["startsAt", "endsAt"],
        },
      }
    );
    const time = 'input[aria-label="Time of Starts at"]';
    await press("Run");
    await typeDay("Ends at", "3/5/2026");
    await typeDay("Starts at", "3/4/2026");
    await set(time, "14:30");
    await press("Start the run");
    await typeDay("Starts at", "");
    await press("Start the run");
    const cleared = {
      asked: asked.length,
      said: said().includes("Fill this in."),
    };
    await typeDay("Starts at", "3/6/2026");
    await press("Start the run");

    const endsAt = new Date("2026-03-05T09:00").toISOString();
    expect(cleared).toStrictEqual({ asked: 1, said: true });
    expect(asked.map(({ input }) => input)).toStrictEqual([
      { startsAt: new Date("2026-03-04T14:30").getTime(), endsAt },
      // The time stays as it was picked while its day is changed.
      { startsAt: new Date("2026-03-06T14:30").getTime(), endsAt },
    ]);
  });

  it("reads a number and an amount as the page's language writes them, holds them to their limits, and refuses one that may be another", async () => {
    const { asked } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            order: { type: "number", maximum: 1500.5 },
            total: { type: "object", "x-grasp-value": { kind: "money" } },
          },
          required: ["order", "total"],
        },
      }
    );
    const tried = async (order: string, amount: string): Promise<string> => {
      await type("Order", order);
      await set('input[aria-label="Amount"]', amount);
      await set('input[aria-label="Currency"]', "KWD");
      const before = asked.length;
      await press("Start the run");
      return asked.length > before
        ? JSON.stringify(asked.at(-1)?.input)
        : [...document.querySelectorAll("form [role='alert']")]
            .map((each) => each.textContent)
            .join(" ");
    };
    const inBoth = async (): Promise<string[]> => [
      await tried("1,000", "1,000"),
      await tried("1.000", "1.000"),
      await tried("2000", "1"),
    ];
    await press("Run");
    const english = await inBoth();
    await act(async () => {
      i18n.loadAndActivate({ locale: "nl", messages: {} });
      await settled();
    });
    const dutch = await inBoth();
    const cents = await tried("0,004", "12,5");
    const unclear = await tried("1.5", "1");
    await act(async () => {
      i18n.loadAndActivate({ locale: "en", messages: {} });
      await settled();
    });

    const thousand =
      '{"order":1000,"total":{"minorUnits":1000000,"currency":"KWD"}}';
    const one = '{"order":1,"total":{"minorUnits":1000,"currency":"KWD"}}';
    expect({ english, dutch }).toStrictEqual({
      english: [thousand, one, "Type 1,500.5 or less."],
      dutch: [one, thousand, "Type 1.500,5 or less."],
    });
    expect(cents).toBe(
      '{"order":0.004,"total":{"minorUnits":12500,"currency":"KWD"}}'
    );
    expect(unclear).toBe("Type a number.");
  });

  it("tells the parts of a date with a time and of money apart by name, in a group of their field's, and marks them where it is wrong", async () => {
    await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            due: { type: "string", format: "date" },
            startsAt: { type: "string", format: "date-time" },
            total: { type: "object", "x-grasp-value": { kind: "money" } },
          },
          required: ["due", "startsAt", "total"],
        },
      }
    );
    const parts = (group: string) =>
      [
        ...document.querySelectorAll(`fieldset[aria-label="${group}"] input`),
      ].map((each) => [nameOf(each), each.getAttribute("aria-invalid")]);
    await press("Run");
    const names = [...document.querySelectorAll("form input")].map(nameOf);
    await typeDay("Due", "3/4/2026");
    await press("Start the run");
    const undated = parts("Starts at");
    await typeDay("Starts at", "3/4/2026");
    await press("Start the run");

    expect(names).toStrictEqual([
      "Due",
      "Starts at",
      "Time of Starts at",
      "Amount",
      "Currency",
    ]);
    expect(undated).toStrictEqual([
      ["Starts at", "true"],
      ["Time of Starts at", "true"],
    ]);
    expect(parts("Total")).toStrictEqual([
      ["Amount", "true"],
      ["Currency", "true"],
    ]);
    expect(
      document.querySelector('fieldset[aria-label="Total"] [role="alert"]')
        ?.textContent
    ).toContain("Type an amount");
  });

  it("names the person picked apart from someone of the same name, with no Teams heading where the organization has no teams", async () => {
    await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: {
            approver: { type: "string", "x-grasp-value": { kind: "person" } },
          },
          required: ["approver"],
          additionalProperties: false,
        },
      },
      [],
      {
        people: [
          { id: "user-ada-111111", name: "Ada Lovelace" },
          { id: "user-ada-222222", name: "Ada Lovelace" },
        ],
        teams: [],
      }
    );
    await press("Run");
    await click(choiceButtons()[0]);
    const headings = groupHeadings();
    await choose("Ada Lovelace (ID …222222)");

    expect({
      headings,
      value:
        document.querySelector<HTMLInputElement>('[role="combobox"]')?.value,
    }).toStrictEqual({
      headings: ["People", "Roles"],
      value: "Ada Lovelace (ID …222222)",
    });
  });

  it("sends the same input again under its key after a start whose answer was lost, and input changed since under a new one", async () => {
    const { asked, keys, peopleRead } = await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          workflow="workflow-1"
        />
      ),
      form,
      [
        new CoreDroppedError(new Error("socket closed")),
        new CoreDroppedError(new Error("socket closed")),
      ]
    );
    await press("Run");
    await type("Who", "Ada");
    await type("Times", "2");
    await press("Start the run");
    await press("Start the run");
    await type("Times", "3");
    await press("Start the run");
    const [lost, again, changed] = keys;

    expect({
      tries: keys.length,
      sameInputSameKey: again === lost,
      changedInputNewKey: changed !== lost,
      asked,
      // No field takes a person: nobody read.
      peopleRead: peopleRead.times,
    }).toStrictEqual({
      tries: 3,
      sameInputSameKey: true,
      changedInputNewKey: true,
      asked: [
        {
          workflow: "workflow-1",
          expected: 3,
          input: { who: "Ada", times: 3 },
          keyed: true,
        },
      ],
      peopleRead: 0,
    });
  });

  it("starts nothing for a workflow core gives no version to start, and says so", async () => {
    await shown(
      () => (
        <RunButton
          live={1}
          name="Invoice review"
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: null,
        args: null,
      }
    );
    await press("Run");

    expect({
      why: said().includes("There is no live version to run."),
      off: button("Start the run")?.disabled,
    }).toStrictEqual({ why: true, off: true });
  });

  it("says in its dialog why it can't start while core can't say how the workflow starts, and asks what it starts with once tried again", async () => {
    let unread = true;
    await shown(
      () => (
        <RunButton
          live={1}
          name="Invoice review"
          paused={false}
          workflow="workflow-1"
        />
      ),
      () => {
        if (unread) {
          throw workflowResourceErrors.create("workflow.resource_unavailable");
        }
        return form;
      }
    );
    await press("Run");
    const before = {
      why: said().includes("This workflow doesn't exist or was deleted."),
      off: button("Start the run")?.disabled,
      asks: document.querySelectorAll('[role="dialog"] :is(input, textarea)')
        .length,
    };
    unread = false;
    act(() => {
      named("Try again")?.focus();
    });
    await click(named("Try again"));
    await type("Who", "Ada");
    await type("Times", "2");

    expect({
      before,
      tryAgain: named("Try again"),
      off: button("Start the run")?.disabled,
      typed: typed(),
      focused: document.activeElement?.closest('[role="dialog"]') !== null,
    }).toStrictEqual({
      before: { why: true, off: true, asks: 0 },
      tryAgain: null,
      off: false,
      typed: ["Ada", "2"],
      focused: true,
    });
  });

  it("keeps the dialog and what was typed when another version goes live and how it starts can't be read, and takes its form once a start was refused", async () => {
    let unread = false;
    let current = form;
    const Page = () => {
      const [live, setLive] = useState(3);
      return (
        <>
          <button
            onClick={() => {
              unread = true;
              current = { ...form, version: 4 };
              setLive(4);
            }}
            type="button"
          >
            Publish v4
          </button>
          <RunButton
            name="Invoice review"
            live={live}
            paused={false}
            workflow="workflow-1"
          />
        </>
      );
    };
    await shown(Page, () => {
      if (unread) {
        throw new Error("Core isn't answering.");
      }
      return current;
    }, [new Error("Another version is live.")]);
    await press("Run");
    await type("Who", "Ada");
    await type("Times", "2");
    await press("Publish v4");
    const kept = said();
    const before = typed();
    unread = false;
    await press("Start the run");

    expect({
      kept: kept.includes("Runs version 3 for real"),
      why: kept.includes("Core isn't answering."),
      typed: before,
      typedNow: typed(),
      refused: said().includes("Another version is live."),
      now: said().includes("Runs version 4 for real"),
      whyNow: said().includes("Core isn't answering."),
    }).toStrictEqual({
      kept: true,
      why: true,
      typed: ["Ada", "2"],
      typedNow: ["Ada", "2"],
      refused: true,
      now: true,
      whyNow: false,
    });
  });

  it("reads the form again from the open dialog, keeping what was typed and focus in it", async () => {
    let unread: boolean | undefined;
    const Page = () => {
      const [live, setLive] = useState(3);
      return (
        <>
          <button
            onClick={() => {
              unread = true;
              setLive(4);
            }}
            type="button"
          >
            Publish v4
          </button>
          <RunButton
            name="Invoice review"
            live={live}
            paused={false}
            workflow="workflow-1"
          />
        </>
      );
    };
    await shown(Page, () => {
      if (unread === true) {
        throw new Error("Core isn't answering.");
      }
      return unread === undefined ? form : { ...form, version: 4 };
    });
    await press("Run");
    await type("Times", "2");
    await press("Publish v4");
    unread = false;
    act(() => {
      button("Try again")?.focus();
    });
    await press("Try again");

    expect({
      why: said().includes("Core isn't answering."),
      version: said().includes("Runs version 4 for real"),
      typed: [...document.querySelectorAll("input")].some(
        ({ value }) => value === "2"
      ),
      focused: document.activeElement?.closest('[role="dialog"]') !== null,
    }).toStrictEqual({ why: false, version: true, typed: true, focused: true });
  });

  it("says what to do about a start refused for an unapproved binding, and leads to where it is approved", async () => {
    const shownFiles: string[] = [];
    await shown(
      () => (
        <RunButton
          name="Invoice review"
          live={1}
          paused={false}
          onFiles={() => {
            shownFiles.push("files");
          }}
          workflow="workflow-1"
        />
      ),
      form,
      [workflowResourceErrors.create("workflow.binding_unapproved")]
    );
    await press("Run");
    await type("Who", "Ada");
    await type("Times", "2");
    await press("Start the run");
    const refused = said().includes(
      "Ask an admin to approve it under the workflow's Settings › What it may use."
    );
    await press("Open What it may use");

    expect({
      refused,
      shownFiles,
      dialog: button("Start the run"),
    }).toStrictEqual({
      refused: true,
      shownFiles: ["files"],
      dialog: undefined,
    });
  });

  it("starts one run however often Enter is pressed, and another only for another input", async () => {
    const opened: string[] = [];
    const { asked, keys } = await shown(
      () => (
        <RunButton
          live={1}
          name="Invoice review"
          onOpenRun={(id) => {
            opened.push(id);
          }}
          paused={false}
          workflow="workflow-1"
        />
      ),
      {
        version: 3,
        args: {
          type: "object",
          properties: { who: { type: "string" } },
          required: ["who"],
        },
      }
    );
    await press("Run");
    await type("Who", "Ada");
    await enter();
    const started = said().includes("The run started.");
    await enter();
    const again = keys.length;
    await type("Who", "Bo");
    await enter();

    expect({
      started,
      again,
      asked: asked.map(({ input }) => input),
      opened,
      next: button("Start the run"),
    }).toStrictEqual({
      started: true,
      again: 1,
      asked: [{ who: "Ada" }, { who: "Bo" }],
      opened: [],
      next: undefined,
    });
  });

  it.each(["starts", "fails"] as const)(
    "takes no other input while a start is under way, then says how it went beside what was sent, with focus back in its field (%s)",
    async (goes) => {
      const { asked } = await shown(
        () => (
          <RunButton
            live={1}
            name="Invoice review"
            paused={false}
            workflow="workflow-1"
          />
        ),
        {
          version: 3,
          args: {
            type: "object",
            properties: {
              who: { type: "string" },
              urgent: { type: "boolean" },
              approver: { type: "string", "x-grasp-value": { kind: "person" } },
            },
            required: ["who", "urgent", "approver"],
          },
        },
        goes === "fails" ? [new Error("Core isn't answering.")] : [],
        { people: [{ id: "user-ada", name: "Ada Lovelace" }], teams: [] }
      );
      const inUse = () => ({
        who: who()?.disabled === false,
        urgent:
          document
            .querySelector('[role="switch"]')
            ?.getAttribute("aria-disabled") !== "true",
        approver:
          document.querySelector<HTMLInputElement>('[role="combobox"]')
            ?.disabled === false,
      });
      const { promise, resolve } = Promise.withResolvers<null>();
      await press("Run");
      await type("Who", "Ada");
      await click(choiceButtons()[0]);
      await choose("Ada Lovelace");
      const before = inUse();
      startHeld = promise;
      act(() => {
        who()?.focus();
      });
      await enter();
      const under = inUse();
      await type("Who", "Bo");
      act(() => {
        // As a browser does with a field that goes out of use.
        who()?.blur();
      });
      await act(async () => {
        resolve(null);
        await settled();
      });
      startHeld = Promise.resolve();
      const after = {
        ...inUse(),
        holds: who()?.value,
        focused: document.activeElement === who(),
        started: said().includes("The run started."),
      };
      await type("Who", "Bo");
      await enter();

      const input = { urgent: false, approver: "person:user-ada" };
      expect({ before, under, after }).toStrictEqual({
        before: { who: true, urgent: true, approver: true },
        under: { who: false, urgent: false, approver: false },
        after: {
          who: true,
          urgent: true,
          approver: true,
          holds: "Ada",
          focused: true,
          started: goes === "starts",
        },
      });
      expect(asked.map((each) => each.input)).toStrictEqual([
        ...(goes === "starts" ? [{ ...input, who: "Ada" }] : []),
        { ...input, who: "Bo" },
      ]);
    }
  );

  it("starts nothing while the workflow is paused, paused under an open dialog too, says so, and starts once it is resumed", async () => {
    const why =
      "This workflow is paused, so it doesn't start new runs. Someone who builds it can resume it.";
    const { asked } = await shown(PausedPage, form);
    const run = button("Run");
    await press("Run");
    act(() => {
      run?.focus();
    });
    await settled();
    const atRest = {
      off: run?.getAttribute("aria-disabled"),
      focused: document.activeElement === run,
      dialog: document.querySelector('[role="dialog"]'),
    };
    await press("Pause or resume");
    await press("Run");
    await type("Who", "Ada");
    await type("Times", "2");
    await press("Pause or resume");
    await enter();
    const paused = {
      asked: asked.length,
      says: said().includes(why),
      off: button("Start the run")?.disabled,
      typed: typed(),
    };
    await press("Pause or resume");
    const resumed = said().includes(why);
    await enter();

    expect({ atRest, paused, resumed, asked: asked.length }).toStrictEqual({
      atRest: { off: "true", focused: true, dialog: null },
      paused: { asked: 0, says: true, off: true, typed: ["Ada", "2"] },
      resumed: false,
      asked: 1,
    });
  });

  it("loads people when a new live version adds a person field while the Run dialog is open", async () => {
    let currentForm: WorkflowStartForm = form;
    const personForm: WorkflowStartForm = {
      version: 4,
      args: {
        type: "object",
        properties: {
          approver: { type: "string", "x-grasp-value": { kind: "person" } },
        },
        required: ["approver"],
        additionalProperties: false,
      },
    };
    const Page = () => {
      const [live, setLive] = useState(3);
      return (
        <>
          <button
            onClick={() => {
              currentForm = personForm;
              setLive(4);
            }}
            type="button"
          >
            Publish v4
          </button>
          <RunButton
            name="Invoice review"
            live={live}
            paused={false}
            workflow="workflow-1"
          />
        </>
      );
    };
    const { peopleRead } = await shown(Page, () => currentForm, [], {
      people: [{ id: "user-ada", name: "Ada Lovelace" }],
      teams: [{ id: "team-finance", name: "Finance" }],
    });
    await press("Run");
    const beforePublish = peopleRead.times;
    await press("Publish v4");
    await click(choiceButtons()[0]);

    expect({
      beforePublish,
      afterPublish: peopleRead.times,
      headings: groupHeadings(),
      offered: [...document.querySelectorAll('[role="option"]')].map((each) =>
        each.textContent.trim()
      ),
    }).toStrictEqual({
      beforePublish: 0,
      afterPublish: 1,
      headings: ["People", "Teams", "Roles"],
      offered: [
        "Ada Lovelace",
        "Finance",
        "Everyone with the Admin role",
        "Everyone with the Builder role",
        "Everyone with the User role",
      ],
    });
  });
});
