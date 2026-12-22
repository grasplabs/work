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
  provider: "anthropic" as const,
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
  provider: "openai" as const,
  inputUsd: 5,
  outputUsd: 30,
  keyed: false,
  whereItRuns: "OpenAI, European Union",
};

/** Grasp's AI as Acme's Grasp says it, with `changes`: nobody chose, $42 used of the default $100. */
const graspAiOf = (changes: Partial<AdminGraspAi> = {}): AdminGraspAi => ({
  source: "grasp",
  access: { organization: false, personal: false },
  chosen: null,
  model: sonnet.model,
  defaultModel: sonnet.model,
  limitUsd: 100,
  limitChosen: false,
  spentUsd: 42,
  models: [sonnet, opus, gpt],
  ...changes,
});

/** A month's meter with nothing reserved, reported or to review. */
const unused = {
  heldUsd: 0,
  reported: 0,
  hits: 0,
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  review: 0,
};

/** What `data` holds under `key`, as the page sent it. */
const fieldOf = (data: unknown, key: string): unknown =>
  typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;

/** Acme's AI use page, its Grasp saying `graspAi` (what it says at each read), and the commands it gave. */
const openAiUse = async (graspAi: AdminGraspAi | (() => AdminGraspAi)) => {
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

/** An element's words as a person reads them: what is hidden from a screen reader left out. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.replaceAll(/\s+/gu, " ").trim();
};

const says = (words: string): boolean => wordsOf(main()).includes(words);

const button = (words: string): HTMLButtonElement | undefined =>
  [...main().querySelectorAll("button")].find(
    (each) => wordsOf(each) === words
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Sets `control`'s value as a person types it, through its own setter. */
const typeInto = async (
  control: HTMLInputElement | HTMLTextAreaElement | null,
  value: string
) => {
  await act(() => {
    if (control === null) {
      return;
    }
    Reflect.getOwnPropertyDescriptor(
      control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value"
    )?.set?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

/** The choice of model: the field a person types in to find one. */
const modelChoice = (): HTMLInputElement | null =>
  main().querySelector<HTMLInputElement>('input[role="combobox"]');

/** An option of the list: named by its words, described by its line under them, and whether it can be chosen. */
const optionOf = (option: Element) => ({
  name: option.getAttribute("aria-label") ?? wordsOf(option),
  detail: wordsOf(
    document.querySelector(
      `[id="${option.getAttribute("aria-describedby") ?? ""}"]`
    ) ?? document.createElement("span")
  ),
  disabled: option.getAttribute("aria-disabled") === "true",
});

/** The model's list, opened as a person opens it: each group's name and its options, each said and whether it can be chosen. */
const openModels = async () => {
  const control = modelChoice();
  await press(control ?? undefined);
  const list = document.querySelector(
    `[id="${control?.getAttribute("aria-controls") ?? ""}"]`
  );
  return {
    loose: [...(list?.querySelectorAll(':scope [role="option"]') ?? [])]
      .filter((option) => option.closest('[role="group"]') === null)
      .map(optionOf),
    groups: [...(list?.querySelectorAll('[role="group"]') ?? [])].map(
      (group) => ({
        heading: wordsOf(
          document.querySelector(
            `[id="${group.getAttribute("aria-labelledby") ?? ""}"]`
          ) ?? group
        ),
        options: [...group.querySelectorAll('[role="option"]')].map(optionOf),
      })
    ),
    option: (name: string): HTMLElement | undefined =>
      [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
        (each) => each.getAttribute("aria-label") === name
      ),
  };
};

/** Picks the model whose words start with `name`, as a person does. */
const pickModel = async (name: string) => {
  const { option } = await openModels();
  await press(option(name));
};

const limitInput = (): HTMLInputElement | null =>
  main().querySelector('[data-slot="number-field-input"]');

/** The field a reservation to end is named in: its ID, or its exception in the report. */
const reservationInput = (): HTMLTextAreaElement | null =>
  main().querySelector<HTMLTextAreaElement>(
    'textarea[placeholder="Reservation ID or exception"]'
  );

/** The one confirmation asked before a reservation ends. */
const confirmBox = (): HTMLElement | undefined =>
  main().querySelector<HTMLElement>('[role="checkbox"]') ?? undefined;

/** An exception of scripts/reconcile-grasp-ai.ts's report that can be settled, as it prints it. */
const settleable = {
  id: "3f2b8c1e-6a4d-4f7b-9c2e-5d8a1b0e7f63",
  issue: "incompleteUsage",
  state: "review",
  priceVersion: 1,
  heldNanos: 5_280_000_000,
  providerRequestId: "msg_01",
  match: "unique",
  recordedUsage: {
    inputTokens: 1000,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheWriteHourTokens: 0,
    listNanos: 2_010_000,
  },
  providerUsage: {
    inputTokens: 12_000,
    outputTokens: 350,
    cacheReadTokens: 9000,
    cacheWriteTokens: 2000,
    cacheWriteHourTokens: 500,
  },
  recoverableListNanos: 13_300_000,
};

/** The bar of this month's use of the limit: how far it is, and what a screen reader hears. */
const meter = () => {
  const bar = main().querySelector('[role="progressbar"]');
  return {
    value: bar?.getAttribute("aria-valuenow"),
    heard: bar?.getAttribute("aria-valuetext"),
  };
};

/** The page with this month's use at `spentUsd` of a $100 limit staff chose: its bar of that use. */
const usedAt = async (spentUsd: number) => {
  await openAiUse(graspAiOf({ spentUsd, limitUsd: 100, limitChosen: true }));
  await until(() => limitInput() !== null);
  return meter();
};

const switches = () => main().querySelectorAll<HTMLElement>('[role="switch"]');

describe("an organization's Grasp's AI", () => {
  it("grants access to organization and personal keys independently", async () => {
    const given = await openAiUse(graspAiOf());
    await until(() => switches().length === 2);
    expect(
      [...switches()].map((item) => item.getAttribute("aria-checked"))
    ).toStrictEqual(["false", "false"]);
    await press(switches()[0]);
    await press(switches()[1]);
    expect(given).toStrictEqual([
      {
        type: "grasp_ai.access",
        payload: { scope: "organization", allowed: true },
      },
      {
        type: "grasp_ai.access",
        payload: { scope: "personal", allowed: true },
      },
    ]);
  });

  it("offers what its Grasp offers, by provider with list prices and where each runs, a provider without Grasp's key out of use and why, and saves the model picked as one command", async () => {
    const given = await openAiUse(graspAiOf());
    await until(() => modelChoice() !== null);
    const atFirst = {
      shown: modelChoice()?.value,
      saveOff: button("Save model")?.disabled,
      where: says("Runs on Anthropic, United States"),
    };
    const { loose, groups } = await openModels();

    await pickModel("Claude Opus 5.5");
    await press(button("Save model"));

    expect({ atFirst, loose, groups, given }).toStrictEqual({
      atFirst: {
        shown: "Claude Sonnet 5.5 (default)",
        saveOff: true,
        where: true,
      },
      loose: [],
      groups: [
        {
          heading: "Anthropic",
          options: [
            {
              name: "Claude Sonnet 5.5 (default)",
              detail:
                "$2 input, $10 output per 1M tokens · Anthropic, United States",
              disabled: false,
            },
            {
              name: "Claude Opus 5.5",
              detail:
                "$4 input, $20 output per 1M tokens · Anthropic, United States",
              disabled: false,
            },
          ],
        },
        {
          heading: "OpenAI (unavailable: no Grasp key in this deployment)",
          options: [
            {
              name: "GPT-5.5",
              detail:
                "$5 input, $30 output per 1M tokens · OpenAI, European Union",
              disabled: true,
            },
          ],
        },
      ],
      given: [{ type: "grasp_ai.model", payload: { model: opus.model } }],
    });
  });

  it("finds a model by its provider's name as it is typed", async () => {
    await openAiUse(graspAiOf());
    await until(() => modelChoice() !== null);

    await typeInto(modelChoice(), "OpenAI");
    const control = modelChoice();
    const list = document.querySelector(
      `[id="${control?.getAttribute("aria-controls") ?? ""}"]`
    );

    expect(
      [...(list?.querySelectorAll('[role="option"]') ?? [])].map((option) =>
        option.getAttribute("aria-label")
      )
    ).toStrictEqual(["GPT-5.5"]);
  });

  it("offers no save for a model picked that its Grasp, read again, no longer offers", async () => {
    let now = graspAiOf();
    const given = await openAiUse(() => now);
    await until(() => modelChoice() !== null);
    await pickModel("Claude Opus 5.5");
    const picked = button("Save model")?.disabled;

    now = graspAiOf({ models: [sonnet, gpt] });
    await press(button("Refresh workspace"));
    await until(
      () => modelChoice()?.value === `${opus.model} (no longer offered)`
    );
    const saveOff = button("Save model")?.disabled;
    await press(button("Save model"));

    expect({ picked, saveOff, given }).toStrictEqual({
      picked: false,
      saveOff: true,
      given: [],
    });
  });

  it("says its figures leave out the use a newer Grasp counts under purposes this admin doesn't know, naming them", async () => {
    const took = { calls: 1, tokensIn: 10, kept: 0, tokensOut: 5, seconds: 0 };
    await openAdmin("/organizations/acme/ai-use", {
      fetchClientGrid: [acme],
      fetchClientAdmin: () =>
        answeredAdmin({
          client: acme,
          snapshot: {
            ...readySnapshot("Acme"),
            graspAi: graspAiOf(),
            usage: [
              {
                day: "2026-12-01",
                use: { reading: { [sonnet.model]: took } },
                leftOut: ["dreams"],
              },
            ],
          },
        }),
      ...sectionReads,
    });
    await until(() => modelChoice() !== null);

    expect({
      said: says(
        "This organization’s release counts AI use for purposes this admin doesn’t know yet (dreams), so the figures below leave that use out. Deploy the current admin to see it."
      ),
    }).toStrictEqual({ said: true });
  });

  it("shows this month's use against its limit, and says when it is near it and when its calls are refused", async () => {
    const underway = {
      ...(await usedAt(42)),
      said: says(
        "Spent this month: $42.00 of $100 (42%). Each request must fit the remaining budget, including pending requests."
      ),
    };
    const near = {
      ...(await usedAt(85)),
      said: says(
        "Spent this month: $85.00 of $100 (85%). Near the monthly limit. Each request must fit the remaining budget, including pending requests."
      ),
    };
    const reached = {
      ...(await usedAt(130)),
      said: says(
        "Spent this month: $130.00 of $100 (130%). Limit reached. Raise the limit or wait for next month."
      ),
    };

    expect({ underway, near, reached }).toStrictEqual({
      underway: { value: "42", heard: "$42.00 of $100", said: true },
      near: { value: "85", heard: "$85.00 of $100", said: true },
      // The bar stops full; the words say how far past it is.
      reached: { value: "100", heard: "$130.00 of $100", said: true },
    });
  });

  it("shows what is reserved and what the cache served apart from what was spent", async () => {
    await openAiUse(
      graspAiOf({
        meter: {
          heldUsd: 1.5,
          reported: 40,
          hits: 30,
          inputTokens: 20_000,
          cacheReadTokens: 15_000,
          cacheWriteTokens: 2000,
          review: 1,
        },
      })
    );
    await until(() => limitInput() !== null);

    expect({
      bar: meter(),
      spent: says("Spent this month: $42.00 of $100 (42%)"),
      held: says("$1.50 reserved. 1 request needs review."),
      cache: says(
        "Cache reads covered 75% of input tokens (15,000 of 20,000). 30 of 40 reported requests had a hit. 2,000 tokens were written to cache."
      ),
    }).toStrictEqual({
      // The bar counts what was spent alone, not what is reserved.
      bar: { value: "42", heard: "$42.00 of $100" },
      spent: true,
      held: true,
      cache: true,
    });
  });

  it("warns that chats can't start once what one reserves doesn't fit beside spend and other reservations, for the limit set and the one typed", async () => {
    await openAiUse(
      graspAiOf({
        limitUsd: 50,
        chatHoldUsd: 6,
        meter: { ...unused, heldUsd: 3 },
      })
    );
    await until(() => limitInput() !== null);
    const warned = () => says("Chats on Claude Sonnet 5.5 can’t start");
    const set = says(
      "Chats on Claude Sonnet 5.5 can’t start with a $50 limit. Each chat request reserves $6.00 before it runs, and $5.00 is available after $42.00 spent and $3.00 already reserved. Reserved money isn’t spend: only the request’s actual cost counts once it is known. Set the limit to at least $51 or choose another model."
    );

    // $42 spent, $3 reserved and $6 for the chat: exactly $51.
    await typeInto(limitInput(), "51");
    const fits = warned();
    await typeInto(limitInput(), "44");
    const lower = says("can’t start with a $44 limit");
    // Spend alone reached this one, which has its own warning.
    await typeInto(limitInput(), "40");
    const reached = warned();

    expect({ set, fits, lower, reached }).toStrictEqual({
      set: true,
      fits: false,
      lower: true,
      reached: false,
    });
  });

  it("says before saving that a limit under this month's use refuses its calls until the next month, takes whole dollars only, and saves it as one command", async () => {
    const given = await openAiUse(graspAiOf());
    await until(() => limitInput() !== null);
    const warning =
      "Spend this month ($42.00) is already at or above $40. Saving this limit will block Grasp’s AI requests until next month.";

    await typeInto(limitInput(), "40");
    const under = {
      warned: says(warning),
      saveOn: button("Save limit")?.disabled === false,
    };
    await typeInto(limitInput(), "12.5");
    const fraction = {
      said: says("Enter a whole US dollar amount from $1 to $50,000."),
      saveOff: button("Save limit")?.disabled,
    };
    await typeInto(limitInput(), "250");
    const over = {
      warned: says(warning),
      said: says("Enter a whole US dollar amount"),
    };
    await press(button("Save limit"));

    expect({ under, fraction, over, given }).toStrictEqual({
      under: { warned: true, saveOn: true },
      fraction: { said: true, saveOff: true },
      over: { warned: false, said: false },
      given: [{ type: "grasp_ai.limit", payload: { limitUsd: 250 } }],
    });
  });

  it("releases one reservation by its ID only while requests need review, once staff confirm for that ID that the provider charged nothing", async () => {
    const releaseOff = () => button("Release reservation")?.disabled;
    await openAiUse(graspAiOf({ meter: { ...unused, heldUsd: 3 } }));
    await until(() => limitInput() !== null);
    const nothingToReview = reservationInput();

    const given = await openAiUse(
      graspAiOf({ meter: { ...unused, heldUsd: 3, review: 2 } })
    );
    await until(() => reservationInput() !== null);
    const { id } = settleable;
    await typeInto(reservationInput(), "3f2b8c1e");
    const partial = {
      said: says("Enter one reservation ID, or one incompleteUsage exception"),
      off: releaseOff(),
    };
    await typeInto(reservationInput(), "9d1c7a52-0b3e-4c8f-a6d4-2e9f5b7c1a80");
    const unconfirmed = releaseOff();
    await press(confirmBox());
    const confirmed = releaseOff();
    // Another ID: the confirmation was for the one before.
    await typeInto(reservationInput(), ` ${id} `);
    const another = releaseOff();
    await press(confirmBox());
    await press(button("Release reservation"));

    expect({
      nothingToReview,
      partial,
      unconfirmed,
      confirmed,
      another,
      given,
      left: reservationInput()?.value,
    }).toStrictEqual({
      nothingToReview: null,
      partial: { said: true, off: undefined },
      unconfirmed: true,
      confirmed: false,
      another: true,
      given: [
        { type: "grasp_ai.release", payload: { id, confirmedUnbilled: true } },
      ],
      left: "",
    });
  });

  it("settles a request the provider did charge for from its exception in the report, showing the provider's counts first and sending no price", async () => {
    const given = await openAiUse(
      graspAiOf({ meter: { ...unused, heldUsd: 5.28, review: 1 } })
    );
    await until(() => reservationInput() !== null);
    await typeInto(reservationInput(), JSON.stringify(settleable, null, 2));
    const shown = {
      counts: says(
        "The provider counted 12,000 input tokens (9,000 read from cache, 2,000 written to cache, 500 of those for one hour) and 350 output tokens."
      ),
      noCharge: says("It doesn’t charge the customer."),
      off: button("Settle usage")?.disabled,
    };
    await press(confirmBox());
    await press(button("Settle usage"));

    const { id, providerRequestId, providerUsage } = settleable;
    expect({ shown, given, left: reservationInput()?.value }).toStrictEqual({
      shown: { counts: true, noCharge: true, off: true },
      given: [
        {
          type: "grasp_ai.settle",
          payload: {
            id,
            providerRequestId,
            providerUsage,
            confirmedUsage: true,
          },
        },
      ],
      left: "",
    });
  });

  it.each([
    ["another issue", { ...settleable, issue: "missingUsage" }],
    ["no unique match", { ...settleable, match: "conflict" }],
    ["nothing held", { ...settleable, heldNanos: 0 }],
    ["no provider ID", { ...settleable, providerRequestId: null }],
    [
      "a provider ID longer than core keeps",
      { ...settleable, providerRequestId: "x".repeat(129) },
    ],
    [
      "no input",
      {
        ...settleable,
        providerUsage: {
          inputTokens: 0,
          outputTokens: 350,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cacheWriteHourTokens: 0,
        },
      },
    ],
    ["no provider counts", { ...settleable, providerUsage: null }],
    ["no price", { ...settleable, recoverableListNanos: null }],
    [
      "more cached than read",
      {
        ...settleable,
        providerUsage: { ...settleable.providerUsage, inputTokens: 1 },
      },
    ],
    ["more than one exception", [settleable]],
  ])("offers nothing to settle for an exception with %s", async (_, pasted) => {
    await openAiUse(graspAiOf({ meter: { ...unused, review: 1 } }));
    await until(() => reservationInput() !== null);
    await typeInto(reservationInput(), JSON.stringify(pasted));

    expect({
      said: says("Enter one reservation ID, or one incompleteUsage exception"),
      settle: button("Settle usage"),
    }).toStrictEqual({ said: true, settle: undefined });
  });

  it("says plainly that the model staff chose can't run there, why, and what its calls go to instead, shows it as chosen, and saves the default picked over it", async () => {
    const given = await openAiUse(graspAiOf({ chosen: gpt.model }));
    await until(() => modelChoice() !== null);
    const atFirst = {
      said: says(
        "Staff selected GPT-5.5, but Grasp has no OpenAI key in this deployment. Requests are using the default model (Claude Sonnet 5.5) instead. Select another model to override the default."
      ),
      shown: modelChoice()?.value,
      saveOff: button("Save model")?.disabled,
    };

    await pickModel("Claude Sonnet 5.5 (default)");
    await press(button("Save model"));

    expect({ atFirst, given }).toStrictEqual({
      atFirst: { said: true, shown: "GPT-5.5", saveOff: true },
      given: [{ type: "grasp_ai.model", payload: { model: sonnet.model } }],
    });
  });

  it("shows a chosen model its Grasp no longer offers as chosen, out of use, and asks for no other choice where nothing can run", async () => {
    const retired = "anthropic/claude-opus-1";
    await openAiUse(graspAiOf({ chosen: retired }));
    await until(() => modelChoice() !== null);
    const shown = modelChoice()?.value;
    const said = says(
      `Staff selected ${retired}, but this organization’s release no longer offers it. Requests are using the default model (Claude Sonnet 5.5) instead.`
    );
    const { loose } = await openModels();

    await openAiUse(
      graspAiOf({
        chosen: gpt.model,
        model: null,
        defaultModel: null,
        models: [{ ...sonnet, keyed: false }, gpt],
      })
    );
    await until(() => says("Staff selected GPT-5.5"));

    expect({
      retiredShown: { said, shown, loose },
      nothingRuns: says(
        "Staff selected GPT-5.5, but Grasp has no OpenAI key in this deployment. No model is currently available on Grasp’s AI for this organization."
      ),
      askedToChoose: says("Select another model"),
    }).toStrictEqual({
      retiredShown: {
        said: true,
        shown: `${retired} (no longer offered)`,
        loose: [
          {
            name: `${retired} (no longer offered)`,
            detail: "",
            disabled: true,
          },
        ],
      },
      nothingRuns: true,
      askedToChoose: false,
    });
  });
});
