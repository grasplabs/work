/* oxlint-disable no-template-curly-in-string -- expressions, as a draft holds them */
// @vitest-environment happy-dom
import { isRecord } from "@grasp-os/shared/json";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import { useStepData } from "./insert-data.tsx";
import { ValueEditor } from "./value-editor.tsx";

// Words with data among them, typed in a step's details: whatever they
// make on the way, the field a person types in stays theirs until they are
// done, what they pick is data, and what was only text stays text.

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
    fields: {
      customer: { kind: "string" },
      amount: { kind: "number" },
      discount: { kind: "number", nullable: true },
      limit: { kind: "number", optional: true },
    },
  },
  steps: [{ id: "send", type: "call" }],
});

const formula = (source: string) => ({ $expr: source });

/** A step whose detail Body holds `first`; every value it takes, and `change`, which changes it from elsewhere. */
const opened = async (first: unknown) => {
  const values: unknown[] = [];
  let give: ((value: unknown) => void) | undefined;
  const Page = () => {
    // As a step's panel keeps it: as text, read again at every change.
    const [text, setText] = useState(JSON.stringify({ body: first }));
    const data = useStepData()(workflow, "send");
    const held: unknown = JSON.parse(text);
    useEffect(() => {
      give = (body) => {
        setText(JSON.stringify({ body }));
      };
    }, []);
    return (
      <ValueEditor
        data={data}
        label="Details"
        locked={false}
        onLeave={() => {}}
        onValue={(next) => {
          setText(JSON.stringify(next));
          values.push(isRecord(next) ? next.body : undefined);
        }}
        value={held}
      />
    );
  };
  await act$(() => {
    root?.unmount();
    document.body.replaceChildren();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Page />
      </I18nProvider>
    );
  });
  return {
    values,
    change: async (value: unknown) => {
      await act$(() => {
        give?.(value);
      });
    },
  };
};

/** The text field of the detail, its words or its formula. */
const field = (): HTMLTextAreaElement | null =>
  document.querySelector("textarea[aria-label='Body']");

/** Types so the detail reads `text`, in the field that is there. */
const type = async (text: string): Promise<void> => {
  const control = field();
  await act$(() => {
    control?.focus();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(control, text);
    control?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Picks the data `name` from the + of the detail, or the choice that says what it holds. */
const pick = async (name: string): Promise<void> => {
  const button = document.querySelector<HTMLButtonElement>(
    "button[aria-label='Insert data into Body'], button[aria-label^='Body: ']"
  );
  await act$(() => {
    button?.focus();
    if (button?.getAttribute("aria-haspopup") === "menu") {
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    } else {
      button?.click();
    }
  });
  const option = [
    ...document.querySelectorAll<HTMLElement>(
      "[role='option'], [role='menuitem'], [role='menuitemradio']"
    ),
  ].find((each) => each.textContent.startsWith(name));
  if (option === undefined) {
    throw new Error(`No choice ${name}`);
  }
  await act$(() => {
    option.click();
  });
};

/** What the detail's choice of data says, where it is one. */
const chosen = () =>
  document
    .querySelector("button[aria-label^='Body: ']")
    ?.getAttribute("aria-label");

/** The buttons that take out a rule. */
const removes = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(
    "button[aria-label='Remove this rule']"
  ),
];

describe("a detail with data among its words", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stays the field it is typed in where its words are data alone on the way, and is that data once opened again", async () => {
    const { values } = await opened(formula("`Hello ${args.customer}`"));
    const control = field();
    await type("{Customer}");
    const alone = { same: field() === control, value: values.at(-1) };
    await type("Dear {Customer}");

    expect(alone).toStrictEqual({
      same: true,
      value: formula("args.customer"),
    });
    expect(field()).toBe(control);
    expect(document.activeElement).toBe(control);
    expect(values.at(-1)).toStrictEqual(formula("`Dear ${args.customer}`"));

    await opened(alone.value);
    expect(chosen()).toBe("Body: Customer");
  });

  it("stays the field it is typed in as data is picked beside text that looks like other data, which stays text to the end", async () => {
    const { values } = await opened("Fill in {Amount}");
    const control = field();
    await pick("Customer");
    const picked = { same: field() === control, words: field()?.value };
    await type("Fill in {Amoun {Customer}");
    await type("Fill in {Amount} {Customer}, please");

    expect(picked).toStrictEqual({
      same: true,
      words: "Fill in {Amount} {Customer}",
    });
    expect(field()).toBe(control);
    expect(values.at(-1)).toStrictEqual(
      formula("`Fill in {Amount} ${args.customer}, please`")
    );
  });

  it("puts data picked among words that hold its name as text under a name of its own, and only that is data", async () => {
    const { values } = await opened("Hi {Customer}");
    await pick("Customer");
    const words = field()?.value;
    const first = values.at(-1);
    await type(`${words ?? ""}!`);

    expect(words).toBe("Hi {Customer} {Customer 2}");
    expect(first).toStrictEqual(formula("`Hi {Customer} ${args.customer}`"));
    expect(values.at(-1)).toStrictEqual(
      formula("`Hi {Customer} ${args.customer}!`")
    );
  });

  it("puts data picked again among words that hold it as data under the same name", async () => {
    const { values } = await opened(formula("`Hi ${args.customer}`"));
    await pick("Customer");

    expect(field()?.value).toBe("Hi {Customer} {Customer}");
    expect(values.at(-1)).toStrictEqual(
      formula("`Hi ${args.customer} ${args.customer}`")
    );
  });

  it("takes data picked in an empty one as it is, and shows what changed it from elsewhere over what was typed", async () => {
    const { values, change } = await opened("Hello");
    await type("");
    await pick("Amount");
    const whole = { chosen: chosen(), value: values.at(-1) };
    await change(formula("`Typed by ${args.customer}`"));
    const elsewhere = field()?.value;
    await type("Typed by {Customer}!");
    await change(formula("args.amount ** 2"));

    expect(whole).toStrictEqual({
      chosen: "Body: Amount",
      value: formula("args.amount"),
    });
    expect(elsewhere).toBe("Typed by {Customer}");
    expect(field()?.value).toBe("args.amount ** 2");
  });
});

describe("a yes or no worked out from data", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("reads as the rule it is, not its formula, and changes as the rule does", async () => {
    const { values } = await opened(formula("args.amount > 500"));
    const compared = document.querySelector<HTMLButtonElement>(
      "button[aria-label='How Amount is compared: is more than']"
    );
    const shown = { formula: field(), compared: compared !== null };
    await act$(() => {
      compared?.focus();
      compared?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    const atLeast = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitemradio']"),
    ].find((each) => each.textContent === "is at least");
    await act$(() => {
      atLeast?.click();
    });

    expect(shown).toStrictEqual({ formula: null, compared: true });
    expect(values.at(-1)).toStrictEqual(formula("args.amount >= 500"));
  });

  it("stays its formula where that says something else than a rule of what may be missing", async () => {
    const shown: (string | undefined)[] = [];
    for (const text of [
      // `null` counts as 0 here, and two that are missing are the same.
      "args.discount <= 5",
      "args.discount == args.limit",
      "args.amount > args.limit",
      // Each says what its rule does.
      "args.discount != null && args.discount <= 5",
      "args.discount > 5",
      "args.amount <= 5",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await opened(formula(text));
      shown.push(field()?.value);
    }

    expect(shown).toStrictEqual([
      "args.discount <= 5",
      "args.discount == args.limit",
      "args.amount > args.limit",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("keeps the last rule of a yes or no worked out from data, which never turns into a plain yes", async () => {
    const { values } = await opened(
      formula('args.amount > 500 && args.customer == "Acme"')
    );
    const two = removes().length;
    await act$(() => {
      removes()[1]?.click();
    });

    expect({ two, left: removes().length }).toStrictEqual({ two: 2, left: 0 });
    expect(values).toStrictEqual([formula("args.amount > 500")]);
  });
});
