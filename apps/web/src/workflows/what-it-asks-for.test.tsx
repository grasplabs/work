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
import { act, useState } from "react";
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
      hasDefault: false,
      defaultValue: null,
      schema: { type: "string" },
    },
    {
      name: "strict",
      label: "Stop invoices without a total",
      sensitive: false,
      set: false,
      value: null,
      hasDefault: true,
      defaultValue: false,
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
    hasDefault: false,
    defaultValue: null,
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
    hasDefault: false,
    defaultValue: null,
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

/** Parameters nothing is set for: one with no default, and defaults of each kind, one of them withheld. */
const unset: WorkflowParams = {
  revision: 3,
  params: [
    { name: "account", schema: { type: "string" } },
    {
      name: "ledger",
      schema: { type: "string" },
      defaultValue: "Purchases",
    },
    { name: "limit", schema: { type: "number" }, defaultValue: 1500 },
    { name: "strict", schema: { type: "boolean" }, defaultValue: true },
    { name: "recipients", schema: texts, defaultValue: ["ops@acme.test"] },
    {
      name: "token",
      schema: { type: "string" },
      sensitive: true,
      hasDefault: true,
    },
  ].map((param) => ({
    label: param.name,
    sensitive: false,
    set: false,
    value: null,
    hasDefault: param.defaultValue !== undefined,
    ...param,
    defaultValue: param.defaultValue ?? null,
  })),
};

/** Renders `content` on a page whose core holds the parameters `held`, answering a save only once `until` is, and records what is asked of it. */
const shown = async (
  content: ReactElement,
  held: WorkflowParams & {
    refused?: boolean;
    until?: Promise<null>;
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
      input: {
        expectedRevision: number;
        values: Record<string, unknown>;
        reset?: string[];
      }
    ): Promise<WorkflowParams> => {
      asked.push({ id, ...input });
      await held.until;
      if (held.refused === true) {
        throw refusal;
      }
      return {
        revision: input.expectedRevision + 1,
        params: held.params.map((param) => {
          if (input.reset?.includes(param.name) === true) {
            return { ...param, set: false, value: null };
          }
          return param.name in input.values
            ? { ...param, set: true, value: input.values[param.name] }
            : param;
        }),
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

/** The parameters `first` on a page that then loads `next`, as it does once a version is published. */
const PublishedPage = ({
  first,
  next,
}: {
  first: WorkflowParams;
  next: WorkflowParams;
}) => {
  const [published, setPublished] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          setPublished(true);
        }}
        type="button"
      >
        Publish
      </button>
      <ResourceParams
        editable
        live={published ? 3 : 2}
        loaded={published ? next : first}
        workflow="workflow-1"
      />
    </>
  );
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

/** What the parameters `numbers` first show on a page in `locale`, what sending each as it is and then two typed values asks of core, and how an unclear one is refused. */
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

  it("shows and takes numbers and money as the page's language writes them, saves none left as it is, and refuses one that may be another", async () => {
    const english = await inLanguage("en", ["1,000", "12.5", "1,5"]);
    const dutch = await inLanguage("nl", ["1.000", "12,5", "1.5"]);
    i18n.loadAndActivate({ locale: "en", messages: {} });

    expect([english.first, dutch.first]).toStrictEqual([
      ["1,234.5", "0.004", "5000.50", "EUR"],
      ["1.234,5", "0,004", "5000,50", "EUR"],
    ]);
    const values = [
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
    await change(amount, "6000.00");
    await act(async () => {
      amount?.form?.requestSubmit();
      await settled();
    });
    const refused = parts();
    await change(amount, "lots");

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

  it("shows of one that isn't set its default, or that it is required, and offers the way back to a default only where there is one", async () => {
    await shown(
      <ResourceParams
        editable
        live={2}
        loaded={{
          ...unset,
          params: [
            ...unset.params,
            ...unset.params.slice(0, 2).map((param) => ({
              ...param,
              name: `${param.name}Set`,
              set: true,
              value: "Sales",
            })),
          ],
        }}
        workflow="workflow-1"
      />
    );
    const rows = [...document.querySelectorAll("form")].map((form) => {
      const row = form.closest('[data-slot="field"]') ?? form.parentElement;
      const field = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        "input:not([type=hidden], [type=checkbox]), textarea"
      );
      return {
        says: ["Required", "Default", "Sensitive"].filter((word) =>
          [...(row?.querySelectorAll('[data-slot="badge"]') ?? [])].some(
            (badge) => badge.textContent === word
          )
        ),
        holds: field?.value ?? null,
        stands: field?.getAttribute("placeholder") ?? null,
        on:
          form.querySelector("[role=switch]")?.getAttribute("aria-checked") ??
          null,
        resets: form.textContent.includes("Use the default"),
      };
    });
    const plain = { holds: "", stands: null, on: null, resets: false };

    expect(rows).toStrictEqual([
      { ...plain, says: ["Required"] },
      { ...plain, says: ["Default"], stands: "Purchases" },
      { ...plain, says: ["Default"], stands: "1,500" },
      { ...plain, says: ["Default"], holds: null, on: "true" },
      { ...plain, says: ["Default"], holds: "ops@acme.test" },
      { ...plain, says: ["Default", "Sensitive"] },
      { ...plain, says: [], holds: "Sales" },
      { ...plain, says: [], holds: "Sales", resets: true },
    ]);
  });

  it("asks nothing of core as Enter is pressed in a field left as it is, so a default is never replaced by nothing", async () => {
    const { asked } = await shown(
      <ResourceParams editable live={2} loaded={unset} workflow="workflow-1" />,
      unset
    );
    await act(async () => {
      for (const form of document.querySelectorAll("form")) {
        form.requestSubmit();
      }
      await settled();
    });

    expect(asked).toStrictEqual([]);
  });

  it.each([
    ["a text", 1, "Sales", { ledger: "Sales" }, "stays"],
    ["a text", 1, "Sales", { ledger: "Sales" }, "moves"],
    ["a list", 4, "bo@acme.test", { recipients: ["bo@acme.test"] }, "stays"],
    ["a list", 4, "bo@acme.test", { recipients: ["bo@acme.test"] }, "moves"],
  ] as const)(
    "takes no newer typing in %s while its save is under way, then gives focus back to its row, unless the person went elsewhere meanwhile",
    async (_kind, at, typed, values, goes) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      const { asked } = await shown(
        <ResourceParams
          editable
          live={2}
          loaded={unset}
          workflow="workflow-1"
        />,
        { ...unset, until: promise }
      );
      const form = document.querySelectorAll("form")[at];
      const other = document.querySelector<HTMLInputElement>("form input");
      const field = (): HTMLInputElement | null =>
        form?.querySelector("input:not([type=hidden]), textarea") ?? null;
      await change(field(), typed);
      await act(async () => {
        field()?.focus();
        form?.requestSubmit();
        await settled();
      });
      const under = { closed: field()?.disabled, others: other?.disabled };
      if (goes === "moves") {
        other?.focus();
      }
      await act(async () => {
        resolve(null);
        await settled();
      });

      expect({
        ...under,
        asked: asked.map((each) => valuesOf(each)),
        open: field()?.disabled === false,
        holds: field()?.value,
        inRow: form?.contains(document.activeElement),
        atOther: document.activeElement === other,
      }).toStrictEqual({
        closed: true,
        others: false,
        asked: [values],
        open: true,
        holds: typed,
        inRow: goes === "stays",
        atOther: goes === "moves",
      });
    }
  );

  it.each(["stays", "moves"] as const)(
    "gives focus to Add item once a list is put back to an empty one, unless the person went elsewhere meanwhile (%s)",
    async (goes) => {
      const held: WorkflowParams = {
        revision: 3,
        params: [
          {
            name: "recipients",
            label: "recipients",
            schema: texts,
            sensitive: false,
            set: true,
            value: ["ann@acme.test"],
            hasDefault: true,
            defaultValue: [],
          },
          ...unset.params.filter(({ name }) => name === "ledger"),
        ],
      };
      const { promise, resolve } = Promise.withResolvers<null>();
      const { asked } = await shown(
        <ResourceParams
          editable
          live={2}
          loaded={held}
          workflow="workflow-1"
        />,
        { ...held, until: promise }
      );
      const [form, others] = document.querySelectorAll("form");
      const other = others?.querySelector("input");
      const reset = [...(form?.querySelectorAll("button") ?? [])].find(
        (each) => each.textContent.trim() === "Use the default"
      );
      reset?.focus();
      await press(form, "Use the default");
      if (goes === "moves") {
        other?.focus();
      }
      await act(async () => {
        resolve(null);
        await settled();
      });

      expect({
        asked,
        fields: form?.querySelectorAll("input").length,
        resets: form?.textContent.includes("Use the default"),
        focused:
          document.activeElement === other
            ? "other"
            : document.activeElement?.textContent.trim(),
      }).toStrictEqual({
        asked: [
          {
            id: "workflow-1",
            expectedRevision: 3,
            values: {},
            reset: ["recipients"],
          },
        ],
        fields: 0,
        resets: false,
        focused: goes === "stays" ? "Add item" : "other",
      });
    }
  );

  it("shows the defaults of a version published since at the same revision where nothing was changed, and keeps what was", async () => {
    const strict = { schema: { type: "boolean" } };
    const recipients = { schema: texts };
    const withDefaults = (on: boolean, to: string): WorkflowParams => ({
      revision: 3,
      params: [
        { name: "strict", ...strict, defaultValue: on },
        { name: "recipients", ...recipients, defaultValue: [to] },
        { name: "strictEdited", ...strict, defaultValue: on },
        { name: "recipientsEdited", ...recipients, defaultValue: [to] },
      ].map((param) => ({
        ...param,
        label: param.name,
        sensitive: false,
        set: false,
        value: null,
        hasDefault: true,
      })),
    });
    const next = withDefaults(false, "new@acme.test");
    const { asked } = await shown(
      <PublishedPage first={withDefaults(true, "ops@acme.test")} next={next} />,
      next
    );
    const forms = [...document.querySelectorAll("form")];
    const [, listForm, strictEdited, listEdited] = forms;
    const rows = () =>
      forms.map((form) => ({
        holds:
          form.querySelector("[role=switch]")?.getAttribute("aria-checked") ??
          [...form.querySelectorAll("textarea, input")].map((each) =>
            each instanceof HTMLInputElement ||
            each instanceof HTMLTextAreaElement
              ? each.value
              : ""
          ),
        saves: canSave(form),
      }));
    await act(async () => {
      strictEdited?.querySelector<HTMLElement>("[role=switch]")?.click();
      await settled();
    });
    await change(listEdited?.querySelector("textarea"), "bo@acme.test");
    const before = rows();
    await act(async () => {
      document.querySelector("button")?.click();
      await settled();
    });
    const after = rows();
    // An item added to the untouched list joins the new default.
    await press(listForm, "Add item");
    await change(
      [...(listForm?.querySelectorAll("textarea") ?? [])].at(-1),
      "cy@acme.test"
    );
    await press(listForm, "Save");
    // Saved by another row meanwhile, the edits still save, with no conflict.
    await press(strictEdited, "Save");
    await press(listEdited, "Save");

    expect({ before, after }).toStrictEqual({
      before: [
        { holds: "true", saves: false },
        { holds: ["ops@acme.test"], saves: false },
        { holds: "false", saves: true },
        { holds: ["bo@acme.test"], saves: true },
      ],
      after: [
        { holds: "false", saves: false },
        { holds: ["new@acme.test"], saves: false },
        { holds: "false", saves: true },
        { holds: ["bo@acme.test"], saves: true },
      ],
    });
    expect(asked).toStrictEqual([
      {
        id: "workflow-1",
        expectedRevision: 3,
        values: { recipients: ["new@acme.test", "cy@acme.test"] },
      },
      {
        id: "workflow-1",
        expectedRevision: 4,
        values: { strictEdited: false },
      },
      {
        id: "workflow-1",
        expectedRevision: 5,
        values: { recipientsEdited: ["bo@acme.test"] },
      },
    ]);
  });

  it("refuses a builder's change to a switch on by default that another builder saved as on meanwhile", async () => {
    const onlyStrict = unset.params.filter(({ name }) => name === "strict");
    const first: WorkflowParams = { revision: 3, params: onlyStrict };
    const pinned: WorkflowParams = {
      revision: 4,
      params: onlyStrict.map((param) => ({ ...param, set: true, value: true })),
    };
    const { asked } = await shown(
      <PublishedPage first={first} next={pinned} />,
      { ...pinned, refused: true }
    );
    const form = document.querySelector("form") ?? undefined;
    const toggle = form?.querySelector<HTMLElement>("[role=switch]");
    await act(async () => {
      toggle?.click();
      await settled();
    });
    // The page reads the parameters again, with the other builder's save.
    await act(async () => {
      document.querySelector("button")?.click();
      await settled();
    });
    await press(form, "Save");

    // Over the revision it was changed at, which core refuses.
    expect(asked).toStrictEqual([
      { id: "workflow-1", expectedRevision: 3, values: { strict: false } },
    ]);
    expect({
      on: toggle?.getAttribute("aria-checked"),
      told: document.querySelector("[data-slot=field-error]")?.textContent,
    }).toStrictEqual({
      on: "false",
      told: "Someone else changed these settings since you opened them. Reload the page, then try again.",
    });
  });

  it("says in one line where parameters come from when there are none", async () => {
    const unpublished = await emptyLine(null, true);
    const unpublishedReader = await emptyLine(null, false);
    const builder = await emptyLine(2, true);
    const reader = await emptyLine(2, false);

    expect({ unpublished, unpublishedReader, builder, reader }).toStrictEqual({
      unpublished: ["Publish it to change these settings."],
      unpublishedReader: ["It isn't published yet."],
      builder: ["None yet. Ask Grasp in its chat to add one."],
      reader: ["Its live version has no settings."],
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
