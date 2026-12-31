// @vitest-environment happy-dom
import { nothing } from "@grasp-os/ui/lib/utils";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { conditionIn } from "./conditions.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { useStepData } from "./insert-data.tsx";
import { RuleEditor } from "./rule-editor.tsx";
import { holdsUnfinished } from "./typed-number.ts";

// A rule that compares data with other data: picked in place of a value and
// swapped back, whoever wrote it, and only what can hold the same offered.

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

const button = (name: string): HTMLButtonElement | null =>
  document.querySelector(`button[aria-label='${name}']`);

/** Presses the button that `name` starts, a menu's by the key that opens it. */
const press = async (name: string): Promise<void> => {
  const found = document.querySelector<HTMLButtonElement>(
    `button[aria-label^='${name}']`
  );
  if (found === null) {
    throw new Error(`No button ${name}`);
  }
  await act$(() => {
    found.focus();
    if (found.getAttribute("aria-haspopup") === "menu") {
      found.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    } else {
      found.click();
    }
  });
};

const options = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(
    "[role='option'], [role='menuitem'], [role='menuitemradio']"
  ),
];

const pick = async (name: string): Promise<void> => {
  const option = options().find((each) => each.textContent.startsWith(name));
  if (option === undefined) {
    throw new Error(`No choice ${name}`);
  }
  await act$(() => {
    option.click();
  });
};

/** Picks `words` for the word of the sentence `label` names. */
const choose = async (label: string, words: string): Promise<void> => {
  await press(label);
  await pick(words);
};

/** What has focus, by its name. */
const focused = () => document.activeElement?.getAttribute("aria-label");

/** The rules as they read, the words to type among them. */
const sentences = (): string[] =>
  [...document.querySelectorAll("li")].map((each) =>
    [...each.querySelectorAll("button, input, span, code")]
      .filter(
        (part) =>
          part.matches("input") ||
          (part.childElementCount === 0 && part.textContent !== "")
      )
      .map((part) =>
        part instanceof HTMLInputElement ? part.value : part.textContent
      )
      .join(" ")
  );

/** What takes each rule out. */
const removes = () => [
  ...document.querySelectorAll<HTMLButtonElement>(
    "button[aria-label='Remove this rule']"
  ),
];

/** Takes out rule `index` from the keyboard: what is left, and where focus stands. */
const takeOut = async (index: number) => {
  await act$(() => {
    const remove = removes()[index];
    remove?.focus();
    remove?.click();
  });
  return {
    at: removes().map((each) => each === document.activeElement),
    on: document.activeElement?.textContent,
    reads: sentences(),
  };
};

/** What the info mark of each custom rule says of it, as a screen reader hears it. */
const notes = () =>
  [
    ...document.querySelectorAll("button[aria-label='More about this rule']"),
  ].map((mark) =>
    (mark.getAttribute("aria-describedby")?.split(" ") ?? [])
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ")
  );

const workflow = JSON.stringify({
  args: {
    kind: "object",
    fields: {
      total: { kind: "number" },
      limit: { kind: "number", optional: true },
      customer: { kind: "string" },
      payer: { kind: "string" },
      urgent: { kind: "boolean" },
    },
  },
  steps: [{ id: "check", type: "if" }],
});

/** The rules of `first`, in the editor; what it writes comes back to it as its page gives it. */
const opened = async (first: string, locked = false) => {
  const saved: string[] = [];
  const Page = () => {
    const [text, setText] = useState(first);
    const data = useStepData()(workflow, "check");
    const condition = conditionIn(text, data);
    const write = (next: string) => {
      saved.push(next);
      setText(next);
    };
    return condition === undefined ? null : (
      <RuleEditor
        always="Always"
        condition={condition}
        data={data}
        locked={locked}
        onCommit={write}
        onEditFormula={nothing}
        onLeave={() => {}}
        onText={write}
      />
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
  return saved;
};

/** Types `text` in the number the rule compares with, then leaves it. */
const typeNumber = async (text: string, leaves = true): Promise<string> => {
  const box = document.querySelector<HTMLInputElement>(
    "input[inputmode='decimal']"
  );
  await act$(() => {
    box?.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(box, text);
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (leaves) {
    await act$(() => {
      box?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  }
  return box?.value ?? "";
};

describe("a rule that compares with a number", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
      i18n.activate("en");
    });
    document.body.replaceChildren();
  });

  it.each([
    { locale: "en", first: "1,000", typed: ["0.004", "1,234.5678", "2000"] },
    { locale: "nl", first: "1.000", typed: ["0,004", "1.234,5678", "2000"] },
  ])(
    "shows it and reads it back as $locale writes one, every digit kept",
    async ({ locale, first, typed }) => {
      i18n.loadAndActivate({ locale, messages: {} });
      const saved = await opened("args.total > 1000");
      const shown = document.querySelector<HTMLInputElement>(
        "input[inputmode='decimal']"
      )?.value;
      const kept: (string | undefined)[] = [];
      for (const each of typed) {
        // oxlint-disable-next-line no-await-in-loop -- one after another
        await typeNumber(each);
        kept.push(saved.at(-1));
      }

      expect({ shown, kept }).toStrictEqual({
        shown: first,
        kept: [
          "args.total > 0.004",
          "args.total > 1234.5678",
          "args.total > 2000",
        ],
      });
    }
  );

  it("keeps what may be another number as it was typed, never as a number, says how to put it right, and reads it once it is", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const saved = await opened("args.total > 500");
    // Each key on its own: a 1 comes before the 1,5.
    await typeNumber("1", false);
    await typeNumber("1,", false);
    const typing = document.querySelector("[role='alert']");
    const left = await typeNumber("1,5");
    const wrong = {
      left,
      held: holdsUnfinished(saved.at(-1) ?? ""),
      said: document.querySelector("[role='alert']")?.textContent,
    };
    // How it is compared can change meanwhile, and what was typed stays.
    await choose("How Total is compared", "is at least");
    const after = document.querySelector<HTMLInputElement>(
      "input[inputmode='decimal']"
    )?.value;
    await typeNumber("");
    const emptied = document.querySelector("[role='alert']")?.textContent;
    await typeNumber("1.5");

    expect({
      typing,
      wrong,
      after,
      emptied,
      rule: saved.at(-1),
      said: document.querySelector("[role='alert']"),
    }).toStrictEqual({
      typing: null,
      wrong: {
        left: "1,5",
        held: true,
        said: "Type a number, such as 1,234.5.",
      },
      after: "1,5",
      emptied: "Type a number, such as 1,234.5.",
      rule: "args.total >= 1.5",
      said: null,
    });
  });
});

describe("a condition as sentences", () => {
  beforeAll(async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    await loadExpressionParser();
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("reads as one for each rule, joined by a word that settles them all, and takes one out", async () => {
    const saved = await opened(
      'args.total > 500 && args.customer == "Acme" && args.urgent'
    );
    const read = sentences();
    await choose("How the rules count", "Any of these is true");
    const any = sentences();
    await act$(() => {
      document
        .querySelectorAll<HTMLButtonElement>(
          "button[aria-label='Remove this rule']"
        )[1]
        ?.click();
    });

    expect({ read, any, left: sentences(), saved }).toStrictEqual({
      read: [
        "Total is more than 500",
        "and Customer is Acme",
        "and Urgent is yes",
      ],
      any: [
        "Total is more than 500",
        "or Customer is Acme",
        "or Urgent is yes",
      ],
      left: ["Total is more than 500", "or Urgent is yes"],
      saved: [
        'args.total > 500 || args.customer == "Acme" || args.urgent',
        "args.total > 500 || args.urgent",
      ],
    });
  });

  it("keeps the keyboard on the way out of the next rule as one amid others is taken out, and on Add rule past the last", async () => {
    const saved = await opened(
      'args.total > 500 && args.customer == "Acme" && args.urgent'
    );
    expect({
      middle: await takeOut(1),
      last: await takeOut(1),
      saved,
    }).toStrictEqual({
      middle: {
        at: [false, true],
        on: "",
        reads: ["Total is more than 500", "and Urgent is yes"],
      },
      last: { at: [false], on: "Add rule", reads: ["Total is more than 500"] },
      saved: ["args.total > 500 && args.urgent", "args.total > 500"],
    });
  });

  it("adds a rule by keyboard, its value there to be typed at once, and keeps focus on what adds one with the last taken out", async () => {
    const saved = await opened("");
    const none = document.body.textContent;
    await act$(() => {
      const add = document.querySelector<HTMLButtonElement>(
        "button[aria-haspopup]"
      );
      add?.focus();
      add?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    // Chosen by its key too: the value is where the next key goes.
    await act$(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    const added = focused();
    await typeNumber("500");
    const reads = sentences();
    await press("Remove this rule");

    expect({
      none,
      added,
      reads,
      left: document.activeElement?.textContent,
      saved,
    }).toStrictEqual({
      none: "AlwaysAdd rule",
      added: "Compare Total with",
      reads: ["Total is more than 500"],
      left: "Add rule",
      saved: ["args.total > 0", "args.total > 500", "args.total > 500", ""],
    });
  });

  it("offers what it may ask about as names alone, and asks about another", async () => {
    const saved = await opened("args.urgent");
    await press("Rule about");
    const offered = options().map((each) => each.textContent);
    await pick("Customer");

    expect({ offered, reads: sentences(), saved }).toStrictEqual({
      offered: ["Total", "Limit", "Customer", "Payer", "Urgent"],
      reads: ["Customer is "],
      saved: ['args.customer == ""'],
    });
  });
});

describe("a rule that compares data with other data", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(async () => {
    await act$(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("takes other data in place of a value, keeps it as the comparison changes, and takes a value again", async () => {
    const saved = await opened("args.total > 500");

    await press("Compare Total with: Choose data");
    const offered = options().map((each) => each.textContent);
    await pick("Limit");
    const shown = button("Compare Total with: Limit")?.textContent;
    await choose("How Total is compared", "is at least");
    await press("Compare Total with: Limit");
    await pick("Type a value");

    expect({ offered, shown, saved }).toStrictEqual({
      offered: ["Limit"],
      shown: "Limit",
      saved: [
        "args.limit != null && args.total > args.limit",
        "args.limit != null && args.total >= args.limit",
        "args.total >= 0",
      ],
    });
    // There to be typed at once.
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Compare Total with"
    );
  });

  it("has the value typed once it is asked for in place of data, and never takes focus from what is changed after", async () => {
    await opened("args.limit != null && args.total > args.limit");
    await press("Compare Total with: Limit");
    await pick("Type a value");
    const asked = focused();
    await choose("Rule about", "Customer");

    expect({ asked, reads: sentences(), after: focused() }).toStrictEqual({
      asked: "Compare Total with",
      reads: ["Customer is "],
      after: "Rule about: Customer",
    });
  });

  it("leaves what was asked or typed of a rule behind once it is taken out", async () => {
    const saved = await opened(
      'args.limit != null && args.total > args.limit && args.customer == "Acme"'
    );
    await press("Compare Total with: Limit");
    await pick("Type a value");
    await typeNumber("1,5");
    await act$(() => {
      document
        .querySelector<HTMLButtonElement>(
          "button[aria-label='Remove this rule']"
        )
        ?.focus();
      document
        .querySelector<HTMLButtonElement>(
          "button[aria-label='Remove this rule']"
        )
        ?.click();
    });

    expect({
      reads: sentences(),
      rule: saved.at(-1),
      focused: focused(),
    }).toStrictEqual({
      reads: ["Customer is Acme"],
      rule: 'args.customer == "Acme"',
      focused: "Remove this rule",
    });
  });

  it("shows a comparison written in the chat as its rule, drops the data for an op that takes none, and offers none where nothing fits", async () => {
    const saved = await opened(
      "args.customer === args.payer && args.urgent && args.total > args.limit * 2"
    );
    const shown = {
      pair: button("Compare Customer with: Payer") !== null,
      yes: button("Compare Urgent with: Choose data"),
      custom: sentences().at(-1),
    };
    await choose("How Customer is compared", "is filled in");

    expect({ shown, saved }).toStrictEqual({
      shown: {
        pair: true,
        yes: null,
        custom: "and args.total > args.limit * 2 Edit",
      },
      saved: [
        '(args.customer ?? "").trim() != "" && args.urgent && args.total > args.limit * 2',
      ],
    });
  });

  it("shows each custom rule as it is written, and says what it is, for who may only look too", async () => {
    const long = "args.customer.length > 6";
    const vip = 'args.customer.startsWith("VIP_")';
    await opened(`${long} && args.urgent && ${vip}`, true);
    const edits = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "button[aria-label^='Edit custom rule']"
      ),
    ].map((each) => [each.getAttribute("aria-label"), each.disabled]);
    const reads = [...document.querySelectorAll("li code")].map(
      (each) => each.textContent
    );
    const says =
      "Written as a formula, as it says more than a simple rule can.";

    expect({ edits, reads, notes: notes() }).toStrictEqual({
      edits: [
        [`Edit custom rule: ${long}`, true],
        [`Edit custom rule: ${vip}`, true],
      ],
      reads: [long, vip],
      notes: [says, says],
    });
  });

  it("says what it compares and changes nothing for who may only look", async () => {
    await opened("args.customer == args.payer", true);

    expect(
      button("Compare Customer with: Payer")?.matches(":disabled")
    ).toBeTruthy();
  });
});
