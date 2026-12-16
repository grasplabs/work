// @vitest-environment happy-dom
import type {
  InterviewChoice,
  PersonaBrief,
  PersonaOption,
} from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewDeleted } from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ChooseInterview } from "../../../research/client/choose.tsx";
import {
  InterviewVisit,
  privateLinkOf,
} from "../../../research/client/interview.tsx";
import type { Claimed } from "../../../research/client/transport.ts";
import { UiWords } from "../frame/ui-words.tsx";
import { localeNames } from "../i18n.ts";
import type { Locale } from "../i18n.ts";

// A staff invitation's first screen on the research site: the language,
// and whom the participant will be, before any notice, guide or microphone.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The catalogs the page loads as a language is picked (i18n.ts
// `chooseLocale`): fetched while this file loads, before any test runs.
await Promise.all([
  import("../locales/fr/messages.po"),
  import("../locales/nl/messages.po"),
]);

const mara: PersonaOption = {
  id: "0d2b8d7e-7f4f-4f43-9f43-5b8f5a7e2c11",
  version: 2,
  name: "Mara Visser",
  title: "Planner",
  company: "Northwind",
};
const joris: PersonaOption = {
  id: "9c1f4f0e-6f1d-4d7b-9a55-2f9c7c1f3b21",
  version: 1,
  name: "Joris Bakker",
  title: "Buyer",
  company: "Contoso",
};
const assigned: PersonaBrief = {
  ...mara,
  createdAt: 0,
  archived: false,
  team: "Logistics",
  kind: "own",
  background: "Plans the weekly routes for twelve drivers.",
  facts: ["Routes are rebuilt every Monday in a spreadsheet."],
  variant: "open",
};

/** A claim as the Worker answers it, still waiting for a choice when `personas` are given. */
const claimed = (locale: "en" | "de", personas?: PersonaOption[]): Claimed => ({
  locale,
  expiresAt: Date.parse("2030-10-12T10:15:00Z"),
  recordingRequired: true,
  trainingAllowed: false,
  ...(personas && { choice: { personas } }),
});

let root: Root | undefined;

/** Lets what each press started come to rest: the answers, and React's updates with them. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each turn waits for the one before
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const offline = async () =>
  await Promise.reject(new Error("Interview unavailable"));

const open = async ({
  persona,
  personas = [mara, joris],
  submit = async () => await Promise.resolve(claimed("de")),
  reclaim = async () => await Promise.resolve(claimed("de")),
}: {
  persona?: PersonaBrief;
  personas?: PersonaOption[];
  submit?: (choice: InterviewChoice) => Promise<Claimed>;
  reclaim?: () => Promise<Claimed>;
} = {}) => {
  const calls = {
    submit: vi.fn<(choice: InterviewChoice) => Promise<Claimed>>(submit),
    reclaim: vi.fn<() => Promise<Claimed>>(reclaim),
    delete: vi.fn<() => Promise<InterviewDeleted>>(
      async () => await Promise.resolve({ deleted: true })
    ),
    onSettled: vi.fn<(answer: Claimed) => void>(),
    onClosed: vi.fn<() => void>(),
  };
  const { onSettled, onClosed } = calls;
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <UiWords>
          <ChooseInterview
            persona={persona}
            personas={personas}
            submit={calls.submit}
            reclaim={calls.reclaim}
            api={{ delete: calls.delete }}
            onSettled={onSettled}
            onClosed={onClosed}
          />
        </UiWords>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  await settle();
  return calls;
};

const text = () => document.body.textContent;

const buttonNamed = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent.trim()) === name ||
      each.getAttribute("aria-label")?.startsWith(`${name}: `) === true
  );
  if (found === undefined) {
    throw new TypeError(`Missing button: ${name}`);
  }
  return found;
};

const press = async (target: HTMLElement) => {
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
  await settle();
};

const pressNamed = async (name: string) => {
  await press(buttonNamed(name));
};

/** Sends the form by its one submit button, whatever language it speaks. */
const send = async () => {
  const submit = document.querySelector('form button[type="submit"]');
  if (!(submit instanceof HTMLButtonElement)) {
    throw new TypeError("Missing submit button");
  }
  await press(submit);
};

const valueOf = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value;

/** Picks whom they'll be, by the words of the radio's row. */
const role = async (label: string) => {
  const radio = [...document.querySelectorAll('[role="radio"]')].find(
    (each) =>
      document.querySelector(`#${each.getAttribute("aria-labelledby")}`)
        ?.textContent === label
  );
  if (!(radio instanceof HTMLElement)) {
    throw new TypeError(`Missing role: ${label}`);
  }
  await press(radio);
};

/** Opens a dropdown or a combobox's list by its button and picks `option`. */
const pick = async (name: string, option: string) => {
  await pressNamed(name);
  const item = [
    ...document.querySelectorAll('[role="menuitemradio"], [role="option"]'),
  ].find((each) => each.textContent.includes(option));
  if (!(item instanceof HTMLElement)) {
    throw new TypeError(`Missing choice: ${option}`);
  }
  await press(item);
};

/** Once the page speaks `locale`: at once if it does, or as it changes to it. */
const untilSpoken = async (locale: Locale): Promise<void> => {
  if (i18n.locale === locale) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const stop = i18n.on("change", () => {
    if (i18n.locale === locale) {
      resolve(true);
    }
  });
  await promise;
  stop();
};

/**
 * Picks the interview's language, and waits until the page speaks it: its
 * catalog comes on its own time, also when it was loaded before, as each
 * import asks Vite for the module first. A test that went on without it
 * would read the language before, and change the next test's.
 */
const pickLanguage = async (locale: Locale) => {
  await pick("Interview language", localeNames[locale]);
  await act(async () => {
    await untilSpoken(locale);
  });
};

const type = async (name: string, value: string) => {
  const element = document.querySelector(`input[name="${name}"]`);
  if (!(element instanceof HTMLInputElement)) {
    throw new TypeError(`Missing field: ${name}`);
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe("Choosing a staff invitation's interview", () => {
  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("starts in the page's language, not the claim's, and sends their own work", async () => {
    i18n.loadAndActivate({ locale: "de", messages: {} });
    const calls = await open();
    expect(buttonNamed("Interview language").getAttribute("aria-label")).toBe(
      "Interview language: Deutsch"
    );
    await type("name", " Ada ");
    await type("team", "Ops");
    await pick("What to talk about", "The work of a team I lead");
    await send();
    expect(calls.submit.mock.calls).toStrictEqual([
      [{ locale: "de", role: "self", name: "Ada", kind: "lead", team: "Ops" }],
    ]);
    expect(calls.onSettled.mock.calls).toStrictEqual([[claimed("de")]]);
  });

  it("sends a fictional person chosen for them", async () => {
    const random = await open();
    await role("A fictional person, chosen for me");
    expect(document.querySelector('input[name="name"]')).toBeNull();
    await pickLanguage("fr");
    await send();
    expect(random.submit.mock.calls).toStrictEqual([
      [{ locale: "fr", role: "random" }],
    ]);
  });

  it("sends the fictional person picked by name", async () => {
    const picked = await open();
    await role("A fictional person I choose");
    await pick("Show the fictional people", "Joris Bakker");
    await send();
    expect(picked.submit.mock.calls).toStrictEqual([
      [{ locale: "en", role: "persona", personaId: joris.id }],
    ]);
  });

  it("speaks the language picked from then on, keeping what they typed", async () => {
    const calls = await open({ personas: [] });
    await type("name", "Ada");
    await type("company", "Northwind");
    await pick("What to talk about", "The work of a team I lead");
    await pickLanguage("nl");
    expect({
      page: i18n.locale,
      name: valueOf("name"),
      company: valueOf("company"),
      kind: valueOf("kind"),
    }).toStrictEqual({
      page: "nl",
      name: "Ada",
      company: "Northwind",
      kind: "lead",
    });
    await send();
    expect(calls.submit.mock.calls).toStrictEqual([
      [
        {
          locale: "nl",
          role: "self",
          name: "Ada",
          kind: "lead",
          company: "Northwind",
        },
      ],
    ]);
  });

  it("asks only about their own work while there is no fictional person to play", async () => {
    const calls = await open({ personas: [] });
    expect(document.querySelector('[role="radio"]')).toBeNull();
    await type("name", "Ada");
    await send();
    expect(calls.submit.mock.calls).toStrictEqual([
      [{ locale: "en", role: "self", name: "Ada", kind: "own" }],
    ]);
  });

  it("with a role staff gave, asks the language alone and says whom they play", async () => {
    const calls = await open({ persona: assigned, personas: [] });
    expect(text()).toContain(
      "The research team chose your role: you’ll play Mara Visser, a fictional person. You’ll read their background and facts after you agree to take part."
    );
    expect(document.querySelector('[role="radio"]')).toBeNull();
    expect(document.querySelector('input[name="name"]')).toBeNull();
    await pickLanguage("nl");
    await send();
    expect(calls.submit.mock.calls).toStrictEqual([
      [{ locale: "nl", role: "assigned" }],
    ]);
  });

  it("goes on when an answer was taken though its reply was lost", async () => {
    const calls = await open({
      personas: [],
      submit: offline,
    });
    await type("name", "Ada");
    await send();
    expect(calls.reclaim).toHaveBeenCalledOnce();
    expect(calls.onSettled.mock.calls).toStrictEqual([[claimed("de")]]);
  });

  it("goes on with what another tab chose when this answer comes second", async () => {
    const calls = await open({
      submit: async () =>
        await Promise.reject(interviewErrors.create("interview.invalid")),
    });
    await role("A fictional person, chosen for me");
    await send();
    expect(calls.onSettled.mock.calls).toStrictEqual([[claimed("de")]]);
  });

  it("asks again, with the people still offered, when the one picked is gone", async () => {
    const calls = await open({
      submit: async () =>
        await Promise.reject(interviewErrors.create("interview.invalid")),
      reclaim: async () => await Promise.resolve(claimed("en", [mara])),
    });
    await role("A fictional person I choose");
    await pick("Show the fictional people", "Joris Bakker");
    await send();
    expect(calls.onSettled).not.toHaveBeenCalled();
    expect(text()).toContain(
      "That choice is no longer available. Choose again."
    );
    await pressNamed("Show the fictional people");
    expect(
      [...document.querySelectorAll('[role="option"]')].map((each) =>
        each.textContent.includes("Joris Bakker")
      )
    ).toStrictEqual([false]);
  });

  it("says to try again when neither the answer nor the claim came back", async () => {
    const calls = await open({
      personas: [],
      submit: offline,
      reclaim: offline,
    });
    await type("name", "Ada");
    await send();
    expect(calls.onSettled).not.toHaveBeenCalled();
    expect(calls.onClosed).not.toHaveBeenCalled();
    expect(text()).toContain(
      "Your choice wasn’t saved. Check your connection and try again."
    );
    expect(
      document.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.disabled
    ).toBeFalsy();
  });

  it("goes back to the link's first screen when the link no longer opens", async () => {
    const calls = await open({
      personas: [],
      submit: async () =>
        await Promise.reject(interviewErrors.create("interview.closed")),
      reclaim: async () =>
        await Promise.reject(interviewErrors.create("interview.closed")),
    });
    await type("name", "Ada");
    await send();
    expect(calls.onClosed).toHaveBeenCalledOnce();
  });

  it("deletes the interview before anything is chosen", async () => {
    const calls = await open();
    await pressNamed("Delete my interview");
    await pressNamed("Delete it");
    expect(calls.delete).toHaveBeenCalledOnce();
    expect(calls.submit).not.toHaveBeenCalled();
    expect(text()).toContain(
      "Your interview and any recordings have been deleted."
    );
    expect(document.querySelector("form")).toBeNull();
  });

  it("opens a staff invitation on this screen alone, in the page's language", async () => {
    i18n.loadAndActivate({ locale: "de", messages: {} });
    const request = vi.fn<typeof fetch>(
      async () => await Promise.resolve(Response.json(claimed("en", [mara])))
    );
    vi.stubGlobal("fetch", request);
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <UiWords>
            <InterviewVisit
              link={privateLinkOf("92bd154f-635d-49b0-845f-9543f09d3496")}
            />
          </UiWords>
        </I18nProvider>
      );
      await Promise.resolve();
    });
    await settle();
    await pressNamed("Open interview");
    expect({
      title: document.querySelector("h1")?.textContent,
      page: i18n.locale,
      language: buttonNamed("Interview language").getAttribute("aria-label"),
      requests: request.mock.calls.map(([path]) => path),
    }).toStrictEqual({
      title: "Before you start",
      page: "de",
      language: "Interview language: Deutsch",
      requests: ["/api/session"],
    });
  });
});
