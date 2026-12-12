// @vitest-environment happy-dom
import type { AdminGraspAi } from "@grasp-os/shared/admin-snapshot";
import { describe, expect, it } from "vite-plus/test";

import { readySnapshot } from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  sectionReads,
  settle,
  until,
} from "../../test/app.tsx";

// Grasp's AI on an organization's AI use page: what its Grasp offers,
// with prices and what can't be chosen there and why; the model chosen
// that can't run there said plainly; a limit under this month's use said
// before it is saved; and each save one command. What the commands do
// there is in core's tests, apps/core/test/ai-providers.test.ts.

const acme = gridRow({ id: "acme", name: "Acme" });

const sonnet = {
  model: "anthropic/claude-sonnet-5-5",
  name: "Claude Sonnet 5.5",
  provider: "anthropic",
  inputUsd: 2,
  outputUsd: 10,
  keyed: true,
  whereItRuns: "Anthropic, United States",
};
const opus = {
  ...sonnet,
  model: "anthropic/claude-opus-5-5",
  name: "Claude Opus 5.5",
  inputUsd: 4,
  outputUsd: 20,
};
const gpt = {
  model: "openai/gpt-5.5",
  name: "GPT-5.5",
  provider: "openai",
  inputUsd: 5,
  outputUsd: 30,
  keyed: false,
  whereItRuns: "OpenAI, European Union",
};

/** Grasp's AI as Acme's Grasp says it, with `changes`: nobody chose, $42 used of the default $100. */
const graspAiOf = (changes: Partial<AdminGraspAi> = {}): AdminGraspAi => ({
  source: "grasp",
  chosen: null,
  model: sonnet.model,
  defaultModel: sonnet.model,
  limitUsd: 100,
  limitChosen: false,
  spentUsd: 42,
  models: [sonnet, opus, gpt],
  ...changes,
});

/** What `data` holds under `key`, as the page sent it. */
const fieldOf = (data: unknown, key: string): unknown =>
  typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;

/** Acme's AI use page, its Grasp saying `graspAi` (what it says at each read), and the commands it gave. */
const openAiUse = async (graspAi?: AdminGraspAi | (() => AdminGraspAi)) => {
  const given: unknown[] = [];
  await openAdmin("/organizations/acme/ai-use", {
    fetchClientGrid: [acme],
    fetchClientAdmin: () =>
      answeredAdmin({
        client: acme,
        snapshot: {
          ...readySnapshot("Acme"),
          graspAi: typeof graspAi === "function" ? graspAi() : graspAi,
        },
      }),
    ...sectionReads,
    commandFn: (data: unknown) => {
      given.push(fieldOf(data, "command"));
      return { refused: null, issuedAt: "2026-12-12T09:00:00.000Z" };
    },
  });
  return given;
};

const main = (): Element => document.querySelector("main") ?? document.body;

const says = (words: string): boolean => main().textContent?.includes(words);

const button = (words: string): HTMLButtonElement | undefined =>
  [...main().querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === words
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Sets `control`'s value as a person does, through its own setter, and says so. */
const typeInto = async (
  control: HTMLInputElement | HTMLSelectElement | null,
  value: string,
  event: "input" | "change"
) => {
  await act(() => {
    if (control === null) {
      return;
    }
    const prototype =
      control instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      control,
      value
    );
    control.dispatchEvent(new Event(event, { bubbles: true }));
  });
  await settle();
};

const modelSelect = (): HTMLSelectElement | null =>
  main().querySelector("select");

const limitInput = (): HTMLInputElement | null =>
  main().querySelector('[data-slot="number-field-input"]');

describe("an organization's Grasp's AI", () => {
  it("offers what its Grasp offers, by provider with list prices, a provider without Grasp's key out of use and why, and saves the model picked as one command", async () => {
    const given = await openAiUse(graspAiOf());
    await until(() => modelSelect() !== null);
    const groups = [...main().querySelectorAll("optgroup")].map((group) => ({
      heading: group.label,
      disabled: group.disabled,
      options: [...group.querySelectorAll("option")].map((option) => ({
        words: option.textContent,
        disabled: option.disabled,
      })),
    }));
    const atFirst = {
      shown: modelSelect()?.value,
      saveOff: button("Save model")?.disabled,
      where: says("Its calls run at Anthropic, United States"),
    };

    await typeInto(modelSelect(), opus.model, "change");
    await press(button("Save model"));

    expect({ groups, atFirst, given }).toStrictEqual({
      groups: [
        {
          heading: "Anthropic",
          disabled: false,
          options: [
            {
              words:
                "Claude Sonnet 5.5 (default): $2 in, $10 out per million tokens",
              disabled: false,
            },
            {
              words: "Claude Opus 5.5: $4 in, $20 out per million tokens",
              disabled: false,
            },
          ],
        },
        {
          heading: "OpenAI: not available, Grasp has no key for it there",
          disabled: true,
          options: [
            {
              words: "GPT-5.5: $5 in, $30 out per million tokens",
              disabled: true,
            },
          ],
        },
      ],
      atFirst: { shown: sonnet.model, saveOff: true, where: true },
      given: [{ type: "grasp_ai.model", payload: { model: opus.model } }],
    });
  });

  it("offers no save for a model picked that its Grasp, read again, no longer offers", async () => {
    let now = graspAiOf();
    const given = await openAiUse(() => now);
    await until(() => modelSelect() !== null);
    await typeInto(modelSelect(), opus.model, "change");
    const picked = button("Save model")?.disabled;

    now = graspAiOf({ models: [sonnet, gpt] });
    await press(button("Read again"));
    await until(() => says(`${opus.model}: not offered now`));
    const saveOff = button("Save model")?.disabled;
    await press(button("Save model"));

    expect({ picked, saveOff, given }).toStrictEqual({
      picked: false,
      saveOff: true,
      given: [],
    });
  });

  it("says before saving that a limit under this month's use refuses its calls until the next month, takes whole dollars only, and saves it as one command", async () => {
    const given = await openAiUse(graspAiOf());
    await until(() => limitInput() !== null);
    const warning =
      "This month’s use, $42.00, is already at or over $40: once this is saved, its calls on Grasp’s AI are refused until the next month.";

    await typeInto(limitInput(), "40", "input");
    const under = {
      warned: says(warning),
      saveOn: button("Save limit")?.disabled === false,
    };
    await typeInto(limitInput(), "12.5", "input");
    const fraction = {
      said: says("A whole number of US dollars, from 1 to $50,000."),
      saveOff: button("Save limit")?.disabled,
    };
    await typeInto(limitInput(), "250", "input");
    const over = {
      warned: says(warning),
      said: says("A whole number of US dollars"),
    };
    await press(button("Save limit"));

    expect({ under, fraction, over, given }).toStrictEqual({
      under: { warned: true, saveOn: true },
      fraction: { said: true, saveOff: true },
      over: { warned: false, said: false },
      given: [{ type: "grasp_ai.limit", payload: { limitUsd: 250 } }],
    });
  });

  it("says plainly that the model staff chose can't run there, why, and what its calls go to instead, shows it as chosen, and saves the default picked over it", async () => {
    const given = await openAiUse(graspAiOf({ chosen: gpt.model }));
    await until(() => modelSelect() !== null);
    const atFirst = {
      said: says(
        "Staff chose GPT-5.5 for it, but Grasp has no OpenAI key there: its calls go to the default, Claude Sonnet 5.5. Choose another to keep it off the default."
      ),
      shown: modelSelect()?.value,
      saveOff: button("Save model")?.disabled,
    };

    await typeInto(modelSelect(), sonnet.model, "change");
    await press(button("Save model"));

    expect({ atFirst, given }).toStrictEqual({
      atFirst: { said: true, shown: gpt.model, saveOff: true },
      given: [{ type: "grasp_ai.model", payload: { model: sonnet.model } }],
    });
  });

  it("shows a chosen model its Grasp no longer offers as chosen, out of use, and asks for no other choice where nothing can run", async () => {
    const retired = "anthropic/claude-opus-1";
    await openAiUse(graspAiOf({ chosen: retired }));
    await until(() => modelSelect() !== null);
    const selected = modelSelect()?.selectedOptions[0];
    const retiredShown = {
      said: says(
        `Staff chose ${retired} for it, but its Grasp no longer offers it: its calls go to the default, Claude Sonnet 5.5.`
      ),
      shown: modelSelect()?.value,
      words: selected?.textContent,
      disabled: selected?.disabled,
    };

    await openAiUse(
      graspAiOf({
        chosen: gpt.model,
        model: null,
        defaultModel: null,
        models: [{ ...sonnet, keyed: false }, gpt],
      })
    );
    await until(() => says("Staff chose GPT-5.5"));

    expect({
      retiredShown,
      nothingRuns: says(
        "Staff chose GPT-5.5 for it, but Grasp has no OpenAI key there: it has no model on Grasp’s AI there now."
      ),
      askedToChoose: says("Choose another"),
    }).toStrictEqual({
      retiredShown: {
        said: true,
        shown: retired,
        words: `${retired}: not offered now`,
        disabled: true,
      },
      nothingRuns: true,
      askedToChoose: false,
    });
  });

  it("says a Grasp of an earlier release can't take a choice yet, and what it runs on", async () => {
    await openAiUse();
    await until(() => says("Not chosen here yet"));

    expect(
      says(
        "This organization’s Grasp runs Grasp’s AI on the default model, with a limit of $100 a month"
      )
    ).toBeTruthy();
  });
});
