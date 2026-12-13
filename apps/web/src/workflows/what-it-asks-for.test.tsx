// @vitest-environment happy-dom
import type {
  WorkflowParams,
  WorkflowStartForm,
} from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ResourceParams } from "./resource-params.tsx";
import { StartInputs } from "./start-inputs.tsx";

// What a workflow asks for, under its settings, against core's
// workflowResources as the page reaches them over RPC, faked: the inputs a
// run of its live version starts with, a row each; its parameters, each
// with its label and value, which a builder saves at the revision read;
// and, where it has none, one line saying where they come from.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const declared: WorkflowParams = {
  revision: 3,
  params: [
    {
      name: "ledger",
      label: "Ledger",
      sensitive: false,
      set: true,
      value: "Purchases",
      schema: { type: "string" },
    },
    {
      name: "strict",
      label: "Stop invoices without a total",
      sensitive: false,
      set: false,
      value: null,
      schema: { type: "boolean" },
    },
  ],
};

/** What a run of the live version starts with, as core's start form says. */
const invoiceArgs = {
  type: "object",
  properties: {
    supplier: { type: "string" },
    total: { type: "number" },
  },
  required: ["supplier"],
};

/** What core's start form gives as the input's schema, as each test sets it. */
const given: { args: Record<string, unknown> | null } = { args: invoiceArgs };

/** Renders `content` on a page whose core records what is asked of it. */
const shown = async (content: ReactElement) => {
  const asked: unknown[] = [];
  const workflowResources = {
    startForm: async (): Promise<WorkflowStartForm> => {
      await Promise.resolve();
      return { version: 2, args: given.args };
    },
    setParams: async (
      id: string,
      input: { expectedRevision: number; values: Record<string, unknown> }
    ): Promise<WorkflowParams> => {
      await Promise.resolve();
      asked.push({ id, ...input });
      return {
        revision: input.expectedRevision + 1,
        params: declared.params.map((param) =>
          param.name in input.values
            ? { ...param, set: true, value: input.values[param.name] }
            : param
        ),
      };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: () => content }),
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
  return { asked };
};

/** The text of each field's label. */
const labels = (): string[] =>
  [...document.querySelectorAll("[data-slot=field-label]")].map((each) =>
    each.textContent.trim()
  );

/** The muted lines that stand in for rows. */
const lines = (): string[] =>
  [...document.querySelectorAll("p")]
    .map((each) => each.textContent.trim())
    .filter((text) => text.length > 0);

/** What the parameters say with none declared, for a version live or not. */
const emptyLine = async (
  live: number | null,
  editable: boolean
): Promise<string[]> => {
  await shown(
    <ResourceParams
      editable={editable}
      live={live}
      loaded={{ revision: 0, params: [] }}
      workflow="workflow-1"
    />
  );
  const said = lines();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return said;
};

/** What the inputs of a live version say, on a page of their own. */
const inputsLine = async (): Promise<string[]> => {
  await shown(<StartInputs editable live={2} workflow="workflow-1" />);
  const said = lines();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return said;
};

describe("what a workflow asks for, on its page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows each parameter its live version declares, with its value, and saves a builder's change at the revision read", async () => {
    const { asked } = await shown(
      <ResourceParams
        editable
        live={2}
        loaded={declared}
        workflow="workflow-1"
      />
    );
    const shownLabels = labels();
    const ledger = document.querySelector<HTMLInputElement>(
      "input:not([type=hidden])"
    );
    const shownValue = ledger?.value;
    await act(async () => {
      if (ledger !== null) {
        Reflect.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(ledger, "Sales");
        ledger.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await settled();
    });
    await act(async () => {
      ledger?.form?.requestSubmit();
      await settled();
    });

    expect({ shownLabels, shownValue, asked }).toStrictEqual({
      shownLabels: ["Ledger", "Stop invoices without a total"],
      shownValue: "Purchases",
      asked: [
        {
          id: "workflow-1",
          expectedRevision: 3,
          values: { ledger: "Sales" },
        },
      ],
    });
  });

  it("says in one line where parameters come from when there are none", async () => {
    const unpublished = await emptyLine(null, true);
    const unpublishedReader = await emptyLine(null, false);
    const builder = await emptyLine(2, true);
    const reader = await emptyLine(2, false);

    expect({ unpublished, unpublishedReader, builder, reader }).toStrictEqual({
      unpublished: ["Publish it to set its parameters."],
      unpublishedReader: ["It isn't published yet."],
      builder: ["None yet. Ask Grasp in its chat to add one."],
      reader: ["Its live version has no parameters."],
    });
  });

  it("lists what a run of its live version starts with, a row each, and tells a builder to publish one that isn't live", async () => {
    await shown(<StartInputs editable live={2} workflow="workflow-1" />);
    const rows = document.body.textContent;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(<StartInputs editable live={null} workflow="workflow-1" />);
    const builder = lines();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(
      <StartInputs editable={false} live={null} workflow="workflow-1" />
    );

    expect({
      supplier: rows.includes("supplierText"),
      total: rows.includes("totalA number, optional"),
      builder,
      reader: lines(),
    }).toStrictEqual({
      supplier: true,
      total: true,
      builder: ["Publish it to see what a run asks for."],
      reader: ["It isn't published yet."],
    });
  });

  it("says in one line what a run takes when its input is no form's: none, one typed as JSON, or nothing to ask", async () => {
    const said: Record<string, string[]> = {};
    for (const [name, args] of [
      ["none", null],
      ["list", { type: "array", items: { type: "string" } }],
      ["empty", { type: "object", properties: {} }],
    ] as const) {
      given.args = args;
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      said[name] = await inputsLine();
    }
    given.args = invoiceArgs;

    expect(said).toStrictEqual({
      none: ["A run starts with a JSON value."],
      list: ["A run starts with a JSON value."],
      empty: ["A run asks for nothing to start."],
    });
  });
});
