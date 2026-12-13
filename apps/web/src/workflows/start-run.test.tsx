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

import { CoreDroppedError } from "../core-dropped-error.ts";
import { StartIndependentRun } from "./start-run.tsx";

// Starting a workflow by hand from its page, against core's RPC as the
// page reaches it, faked: an independent workflow starts at the version
// core named, with exactly the input its form makes, under one key per
// input sent (the same input again after a lost answer, the same key);
// whom a person field may name is read only as Run opens on one, never as
// the page loads; a field it can't send stops the start before core is asked; one core
// gives no version for has no Run. An App's workflow starts with the
// JSON typed, or none, and links to its run. A start form core can't give
// says why there is no Run; a start refused for an unapproved binding
// says what to do and leads to where it is approved.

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

/**
 * `page` shown with core faked, its start form `given` or refused with it,
 * whom a person field may name `people`, and its starts refused, one each,
 * with `refusals` while any are left: what core was asked to start, the
 * key of each start it was asked, and how often it was asked whom a
 * person field may name.
 */
const shown = async (
  page: () => ReactNode,
  given: WorkflowStartForm | Error | (() => WorkflowStartForm),
  refusals: Error[] = [],
  people: WorkflowStartPeople | null = null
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
      return people;
    },
    start: async (
      workflow: string,
      start: { expected: number; args: unknown; key: string }
    ) => {
      await Promise.resolve();
      keys.push(start.key);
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
      return { runId: "run-1" };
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

/** What the dialog says now. */
const said = (): string => document.body.textContent;

describe("starting a workflow by hand", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("starts an independent workflow at core's version with exactly the input its form makes, after a field it can't send", async () => {
    const { asked } = await shown(
      () => <StartIndependentRun live={1} workflow="workflow-1" />,
      form
    );
    await press("Run");
    await type("who", "Ada");
    await type("times", "two");
    await press("Start the run");
    const refused = { asked: asked.length, said: said() };
    await type("times", "2");
    await press("Start the run");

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

  it("has a person picked from a search, never typed, for a field that takes one: a person, a team or a role, read only once Run opens", async () => {
    const { asked, peopleRead } = await shown(
      () => <StartIndependentRun live={1} workflow="workflow-1" />,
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
      said: said().includes("Fill this in."),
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

  it("names the person picked apart from someone of the same name, with no Teams heading where the organization has no teams", async () => {
    await shown(
      () => <StartIndependentRun live={1} workflow="workflow-1" />,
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
      () => <StartIndependentRun live={1} workflow="workflow-1" />,
      form,
      [
        new CoreDroppedError(new Error("socket closed")),
        new CoreDroppedError(new Error("socket closed")),
      ]
    );
    await press("Run");
    await type("who", "Ada");
    await type("times", "2");
    await press("Start the run");
    await press("Start the run");
    await type("times", "3");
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

  it("offers no Run for a workflow core gives no version to start", async () => {
    await shown(() => <StartIndependentRun live={1} workflow="workflow-1" />, {
      version: null,
      args: null,
    });

    expect(button("Run")).toBeUndefined();
  });

  it("says why it can't offer Run when core can't say how the workflow starts", async () => {
    await shown(
      () => <StartIndependentRun live={1} workflow="workflow-1" />,
      workflowResourceErrors.create("workflow.resource_unavailable")
    );

    expect({
      start: button("Run"),
      said: said().includes(
        "Run isn't available: This workflow doesn't exist or was deleted."
      ),
    }).toStrictEqual({ start: undefined, said: true });
  });

  it("says what to do about a start refused for an unapproved binding, and leads to where it is approved", async () => {
    const shownFiles: string[] = [];
    await shown(
      () => (
        <StartIndependentRun
          live={1}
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
    await type("who", "Ada");
    await type("times", "2");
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
          <StartIndependentRun live={live} workflow="workflow-1" />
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
