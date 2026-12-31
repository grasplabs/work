// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { ActionFields } from "./connected-action.tsx";
import { documentOf } from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { useStepData } from "./insert-data.tsx";
import { ActionsProvider } from "./workflow-actions.ts";
import type { ActionSource } from "./workflow-actions.ts";

// What a step gives an app's action, filled in by the names the action
// gives them: written as the app takes it, what is still needed said, the
// run's files picked and never typed, and a request the fields don't show
// kept whole and in sight.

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

const workflow = JSON.stringify({
  args: {
    kind: "object",
    fields: { invoice: { kind: "file" }, sender: { kind: "string" } },
  },
  steps: [{ id: "send", type: "call" }],
});

const input = {
  type: "object",
  properties: {
    subject: { type: "string" },
    to: { type: "array", items: { type: "string", format: "email" } },
    attachments: {
      type: "array",
      items: {
        type: "object",
        properties: { file: { type: "string", format: "uuid" } },
        required: ["file"],
      },
    },
  },
  required: ["subject", "to"],
};

const opened = async (first: unknown, readable = true) => {
  const values: unknown[] = [];
  const actions: ActionSource = {
    seen: () => null,
    soulsSeen: () => null,
    souls: async () => await Promise.resolve([]),
    list: async () => await Promise.resolve({ actions: [], apps: [] }),
    functions: async () => await Promise.resolve([]),
    prepare: async () => await Promise.reject(new Error("Not asked here")),
    input: async () =>
      readable
        ? await Promise.resolve({ input, output: null, readOnly: false })
        : await Promise.reject(new Error("Gone")),
  };
  const Page = () => {
    const [value, setValue] = useState(first);
    const data = useStepData()(workflow, "send");
    return (
      <ActionsProvider value={actions}>
        <ActionFields
          call={{ contract: "action/mail/abc", action: "send" }}
          data={data}
          document={documentOf(workflow)}
          label="What it's given"
          locked={false}
          onLeave={() => {}}
          onValue={(next) => {
            setValue(next);
            values.push(next);
          }}
          value={value}
        />
      </ActionsProvider>
    );
  };
  await act$(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Page />
      </I18nProvider>
    );
  });
  return values;
};

const type = async (name: string, text: string): Promise<void> => {
  const field = document.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label='${name}']`
  );
  await act$(() => {
    field?.focus();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Opens the menu of the button that reads `name`, and picks `choice` in it. */
const pick = async (name: string, choice: string): Promise<void> => {
  await act$(() => {
    const button = [...document.querySelectorAll("button")].find(
      (each) => each.textContent === name
    );
    button?.focus();
    button?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>("[role='menuitem']")]
      .find((each) => each.textContent.startsWith(choice))
      ?.click();
  });
};

const text = (): string => document.body.textContent;

describe("what a step gives an app's action", () => {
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

  it("is filled in by name, and says what is still needed until it is", async () => {
    const values = await opened({});
    const needed = text().includes(
      "Still needed before it can run: Subject and To."
    );
    await type("Subject", "Your invoice");
    // A list's one item goes by the list's name.
    await type("To", "ada@acme.test");

    expect([
      needed,
      values.at(-1),
      text().includes("Still needed"),
    ]).toStrictEqual([
      true,
      { subject: "Your invoice", to: ["ada@acme.test"] },
      false,
    ]);
  });

  it("attaches a file the run has, picked by its name", async () => {
    const values = await opened({ subject: "Hi", to: ["ada@acme.test"] });
    await pick("Add detail", "Attachments");
    await pick("Add a file", "Invoice");

    expect(values.at(-1)).toStrictEqual({
      subject: "Hi",
      to: ["ada@acme.test"],
      attachments: [{ file: { $expr: "args.invoice.id" } }],
    });
  });

  it("shows a request it has no field for whole, and one it can't read with why", async () => {
    await opened({ subject: "Hi", priority: "high" });
    const extra = document.querySelector("textarea[aria-label='Priority']");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened({ subject: "Hi" }, false);

    expect([
      extra !== null,
      document.querySelector("textarea[aria-label='Subject']") !== null,
      text().includes("couldn't be read"),
    ]).toStrictEqual([true, true, true]);
  });
});
