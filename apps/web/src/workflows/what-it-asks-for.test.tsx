// @vitest-environment happy-dom
import { isRecord } from "@grasp-os/shared/json";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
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

/** Parameters whose values are numbers: one of thousands, one of thousandths, and money. */
const numbers: WorkflowParams = {
  revision: 3,
  params: [
    { name: "limit", value: 1234.5, schema: { type: "number" } },
    { name: "rate", value: 0.004, schema: { type: "number" } },
    {
      name: "budget",
      value: { minorUnits: 500_050, currency: "EUR" },
      schema: { type: "object", "x-grasp-value": { kind: "money" } },
    },
  ].map((param) => ({
    ...param,
    label: param.name,
    sensitive: false,
    set: true,
  })),
};

const texts = { type: "array", items: { type: "string" } };

/** Parameters of parts, as core says each: its value where one is set. */
const structured: WorkflowParams = {
  revision: 3,
  params: [
    { name: "recipients", schema: texts, value: ["ann@acme.test"] },
    {
      name: "limits",
      schema: {
        type: "object",
        properties: {
          most: { type: "integer", maximum: 10 },
          note: { type: "string" },
        },
        required: ["most"],
      },
      value: { most: 4 },
    },
    { name: "level", schema: { type: "string", enum: ["low", "high"] } },
    {
      name: "fallback",
      schema: { anyOf: [texts, { type: "null" }] },
      value: ["ops"],
    },
    { name: "tokens", schema: texts, sensitive: true, set: true },
    {
      // Its fields normalize to UTC, which a save would lose on an offset.
      name: "since",
      schema: {
        type: "object",
        properties: { at: { type: "string", format: "date-time" } },
        required: ["at"],
      },
      value: { at: "2026-01-05T09:00:07+02:00" },
    },
  ].map((param) => ({
    label: param.name,
    sensitive: false,
    set: param.value !== undefined,
    ...param,
    value: param.value ?? null,
  })),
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

/** What core says as it refuses a save. */
const refusal = workflowResourceErrors.create("workflow.params_conflict");

/** Renders `content` on a page whose core holds the parameters `held`, and records what is asked of it. */
const shown = async (
  content: ReactElement,
  held: WorkflowParams & {
    refused?: boolean;
    /** What a save waits for. */
    until?: Promise<boolean>;
  } = declared
) => {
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
      asked.push({ id, ...input });
      await held.until;
      if (held.refused === true) {
        throw refusal;
      }
      return {
        revision: input.expectedRevision + 1,
        params: held.params.map((param) =>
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

/** The values a save asked core to set. */
const valuesOf = (asked: unknown): unknown =>
  isRecord(asked) ? asked.values : undefined;

/** The words of the elements `ids` name. */
const wordsAt = (ids: string | null): string =>
  (ids?.split(" ") ?? [])
    .map((id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent)
    .join(" ")
    .trim();

/** What a screen reader calls `control`: a label it is wired to before its own. */
const nameOf = (control: Element): string =>
  wordsAt(control.getAttribute("aria-labelledby")) ||
  (control.getAttribute("aria-label") ?? "");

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

/** The inputs of the parameters' forms, in order. */
const fields = () => [
  ...document.querySelectorAll<HTMLInputElement>(
    "form input:not([type=hidden])"
  ),
];

/** What the parameters `numbers` first show on a page in `locale`, what saving each as it is and then two typed values sends, and how an unclear one is refused. */
const inLanguage = async (
  locale: string,
  [limit, amount, unclear]: readonly [string, string, string]
) => {
  i18n.loadAndActivate({ locale, messages: {} });
  const { asked } = await shown(
    <ResourceParams editable live={2} loaded={numbers} workflow="workflow-1" />,
    numbers
  );
  const type = async (at: number, value: string): Promise<void> => {
    const field = fields()[at];
    await act(async () => {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, value);
      field?.dispatchEvent(new Event("input", { bubbles: true }));
      await settled();
    });
  };
  const save = async (at: number): Promise<void> => {
    await act(async () => {
      fields()[at]?.form?.requestSubmit();
      await settled();
    });
  };
  const first = fields().map(({ value }) => value);
  await save(0);
  await save(1);
  await save(2);
  await type(0, limit);
  await save(0);
  await type(2, amount);
  await save(2);
  const saved = asked.length;
  await type(0, unclear);
  await save(0);
  const refused = {
    asked: asked.length - saved,
    said: document.body.textContent.includes("Type a number."),
  };
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return { first, refused, values: asked.map((each) => valuesOf(each)) };
};

/** The inputs of the budget: what each is called, and what is wrong with it. */
const parts = () =>
  [...document.querySelectorAll('fieldset[aria-label="budget"] input')].map(
    (each) => ({
      name: nameOf(each),
      wrong: each.getAttribute("aria-invalid"),
      why: wordsAt(each.getAttribute("aria-describedby")),
    })
  );

/** Those inputs, both wrong for the reason `why`. */
const both = (why: string) =>
  ["Amount", "Currency"].map((name) => ({ name, wrong: "true", why }));

/** Types or picks `value` in `field`. */
const change = async (
  field: HTMLElement | null | undefined,
  value: string
): Promise<void> => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, value);
    field?.dispatchEvent(
      new Event(field.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      })
    );
    await settled();
  });
};

/** Presses the button called `name` in `form`. */
const press = async (
  form: HTMLFormElement | undefined,
  name: string
): Promise<void> => {
  await act(async () => {
    [...(form?.querySelectorAll("button") ?? [])]
      .find(
        (each) =>
          each.getAttribute("aria-label") === name ||
          each.textContent.trim() === name
      )
      ?.click();
    await settled();
  });
};

/** Whether `form` holds something to save. */
const canSave = (form: HTMLFormElement | undefined): boolean =>
  form?.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled ===
  false;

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

  it("keeps what is typed while a save is on its way, to be saved next", async () => {
    const gate = Promise.withResolvers<boolean>();
    const { asked } = await shown(
      <ResourceParams
        editable
        live={2}
        loaded={declared}
        workflow="workflow-1"
      />,
      { ...declared, until: gate.promise }
    );
    const [ledger] = fields();
    const type = async (value: string): Promise<void> => {
      await act(async () => {
        Reflect.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(ledger, value);
        ledger?.dispatchEvent(new Event("input", { bubbles: true }));
        await settled();
      });
    };
    const save = async (): Promise<void> => {
      await act(async () => {
        ledger?.form?.requestSubmit();
        await settled();
      });
    };
    await type("Salse");
    await save();
    await type("Sales");
    await act(async () => {
      gate.resolve(true);
      await settled();
    });
    const kept = ledger?.value;
    await save();

    expect({ kept, asked }).toStrictEqual({
      kept: "Sales",
      asked: [
        { id: "workflow-1", expectedRevision: 3, values: { ledger: "Salse" } },
        { id: "workflow-1", expectedRevision: 4, values: { ledger: "Sales" } },
      ],
    });
  });

  it("keeps the text typed for a value while a save is on its way, though what it saved would fit ordinary fields", async () => {
    const gate = Promise.withResolvers<boolean>();
    await shown(
      <ResourceParams
        editable
        live={2}
        loaded={structured}
        workflow="workflow-1"
      />,
      { ...structured, until: gate.promise }
    );
    const since = [...document.querySelectorAll("form")].at(-1);
    const later = '{"at":"2026-01-06T09:00:00.000Z"}';
    await change(
      since?.querySelector("textarea"),
      '{"at":"2026-01-05T09:00:00.000Z"}'
    );
    await press(since, "Save");
    await change(since?.querySelector("textarea"), later);
    await act(async () => {
      gate.resolve(true);
      await settled();
    });

    expect({
      kept: since?.querySelector("textarea")?.value,
      canSave: canSave(since),
    }).toStrictEqual({ kept: later, canSave: true });
  });

  it("shows and takes numbers and money as the page's language writes them, saves each unchanged to its last digit, and refuses one that may be another", async () => {
    const english = await inLanguage("en", ["1,000", "12.5", "1,5"]);
    const dutch = await inLanguage("nl", ["1.000", "12,5", "1.5"]);
    i18n.loadAndActivate({ locale: "en", messages: {} });

    expect([english.first, dutch.first]).toStrictEqual([
      ["1,234.5", "0.004", "5000.50", "EUR"],
      ["1.234,5", "0,004", "5000,50", "EUR"],
    ]);
    const values = [
      { limit: 1234.5 },
      { rate: 0.004 },
      { budget: { minorUnits: 500_050, currency: "EUR" } },
      { limit: 1000 },
      { budget: { minorUnits: 1250, currency: "EUR" } },
    ];
    expect([english.values, dutch.values]).toStrictEqual([values, values]);
    const refused = { asked: 0, said: true };
    expect([english.refused, dutch.refused]).toStrictEqual([refused, refused]);
  });

  it("names an amount and its currency apart, in a group of their parameter's name, and marks both where they are no money or core refuses them", async () => {
    await shown(
      <ResourceParams
        editable
        live={2}
        loaded={numbers}
        workflow="workflow-1"
      />,
      { ...numbers, refused: true }
    );
    const names = fields().map((each) => nameOf(each));
    const ids = new Set(fields().map(({ id }, at) => id || String(at)));
    const amount = fields().find((each) => nameOf(each) === "Amount");
    await act(async () => {
      amount?.form?.requestSubmit();
      await settled();
    });
    const refused = parts();
    await act(async () => {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(amount, "lots");
      amount?.dispatchEvent(new Event("input", { bubbles: true }));
      await settled();
    });

    expect(names).toStrictEqual(["limit", "rate", "Amount", "Currency"]);
    expect(ids.size).toBe(4);
    expect(refused).toStrictEqual(
      both(
        "Someone else changed these settings since you opened them. Reload the page, then try again."
      )
    );
    expect(parts()).toStrictEqual(
      both("Type an amount, such as 100.00, and a currency, such as EUR.")
    );
  });

  it("fills in a list, a group, a choice and one that may be empty with ordinary fields, never one that would show a secret or lose a part of its value", async () => {
    const { asked } = await shown(
      <ResourceParams
        editable
        live={2}
        loaded={structured}
        workflow="workflow-1"
      />,
      structured
    );
    const forms = [...document.querySelectorAll("form")];
    const [recipients, limits, level, fallback, tokens, since] = forms;
    const first = {
      recipient: recipients?.querySelector("textarea")?.value,
      most: limits?.querySelector("input")?.value,
      // Nothing is set yet, so there is nothing to save.
      level: canSave(level),
      tokens: {
        shown: tokens?.querySelector("textarea") !== null,
        fields: tokens?.querySelectorAll("input").length,
        value: tokens?.querySelector("input")?.value,
      },
      since: since?.querySelector("textarea")?.value,
    };

    await press(recipients, "Add item");
    await change(recipients?.querySelectorAll("textarea")[1], "bo@acme.test");
    await press(recipients, "Save");
    await change(limits?.querySelector("input"), "11");
    const tooMany = {
      canSave: canSave(limits),
      said: limits?.textContent.includes("Type 10 or less."),
    };
    await change(limits?.querySelector("input"), "7");
    await press(limits, "Save");
    await change(level?.querySelector("select"), "high");
    await press(level, "Save");
    await press(fallback, "Remove Fallback");
    await press(fallback, "Save");

    expect({ first, tooMany }).toStrictEqual({
      first: {
        recipient: "ann@acme.test",
        most: "4",
        level: false,
        tokens: { shown: false, fields: 1, value: "" },
        since: '{"at":"2026-01-05T09:00:07+02:00"}',
      },
      tooMany: { canSave: false, said: true },
    });
    expect(asked.map((each) => valuesOf(each))).toStrictEqual([
      { recipients: ["ann@acme.test", "bo@acme.test"] },
      { limits: { most: 7 } },
      { level: "high" },
      { fallback: null },
    ]);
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
      supplier: rows.includes("SupplierText"),
      total: rows.includes("TotalA number, optional"),
      builder,
      reader: lines(),
    }).toStrictEqual({
      supplier: true,
      total: true,
      builder: ["Publish it to see what a run asks for."],
      reader: ["It isn't published yet."],
    });
  });

  it("says in one line what a run takes when its input has no named parts, or asks nothing", async () => {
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
      none: ["A run starts with one value."],
      list: ["A run starts with one value."],
      empty: ["A run asks for nothing to start."],
    });
  });
});
