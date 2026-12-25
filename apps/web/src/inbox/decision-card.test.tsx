// @vitest-environment happy-dom
import { decisionErrors } from "@grasp-os/shared/decisions";
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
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
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { DecisionCard } from "./decision-card.tsx";

// A decision's card when what it asks becomes withheld while it is open
// (GRA-1988), against core's `decisions` faked as core answers: an
// approval is refused (`decision.withheld`), and the decision read again,
// or reviewed, is the withheld one. The card shows what core serves now:
// the prompt it showed is gone, the note says why, and only Decline is left.
// And its confirmation as an App's page could try to time it: Confirm
// waits until the person stopped pressing and typing for its delay.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The prompt the card shows before its ask is withheld. */
const prompt = "Pay Globex the 50,000 it asked for?";

/** The decision as core serves it while its run may read what it read. */
const asked: DecisionView = {
  id: "decision-1",
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("invoices"),
  run: runIdSchema.parse("run-1"),
  description: prompt,
  input: { supplier: "Globex", amount: 50_000 },
  status: "open",
  expiresAt: "2026-11-20T09:00:00.000Z",
  revision: "revision-asked",
};

const { input: _input, ...unasked } = asked;

/** The same decision once withheld, as core serves it then: no input. */
const withheld: DecisionView = {
  ...unasked,
  description:
    "Grasp can't show what this decision asks because access to its sources is restricted.",
  withheld: "revoked",
  revision: "revision-withheld",
};

/** The same decision while its run's evidence can't be checked. */
const unchecked: DecisionView = {
  ...unasked,
  description:
    "What this decision asks can't be shown right now. Try again in a moment.",
  withheld: "unchecked",
  revision: "revision-unchecked",
};

/** The note the card shows for a withheld decision. */
const note = "What this decision asks is withheld, so you can only reject it.";

/** The note it shows while what it asks can't be checked. */
const uncheckedNote =
  "What this decision asks can't be shown right now, so it can't be answered yet. Try again in a moment.";

/** Lets renders and the faked core's answers settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

/**
 * Shows the card on a faked core whose `decisions` are `api`, for the
 * decision its page's loader gives, `asked` at first, as the decision's
 * own page does; `give` loads the page again on another.
 */
const shown = async (
  api: Readonly<Record<string, unknown>>,
  showSource?: boolean
) => {
  const core = {
    withSession: async <T,>(
      action: (session: { decisions: typeof api }) => Promise<T>
    ): Promise<T> => await action({ decisions: api }),
  };
  let given = asked;
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    loader: () => given,
    component: () => (
      <DecisionCard decision={page.useLoaderData()} showSource={showSource} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settle();
  return {
    give: async (decision: DecisionView): Promise<void> => {
      given = decision;
      await act(async () => {
        await router.invalidate();
      });
      await settle();
    },
  };
};

/** The card's answer buttons, by their text. */
const answerButtons = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((button) => button.textContent.trim())
    .filter((text) => text === "Approve" || text === "Decline");

/** Presses the button whose text is `label`, focused first as a press does. */
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === label
  );
  if (!button) {
    throw new TypeError(`No ${label} button`);
  }
  await act(async () => {
    button.focus();
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/**
 * What of the clock the confirmation reads, faked: its delay's timer, and
 * the time a press or key lands at.
 */
const confirmClock: ("setTimeout" | "clearTimeout" | "performance")[] = [
  "setTimeout",
  "clearTimeout",
  "performance",
];

/** Lets `ms` pass on the faked clock. */
const passed = async (ms: number): Promise<void> => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await settle();
};

/** Lets the confirmation's delay pass on the faked clock, so Confirm can be pressed. */
const pastDelay = async (): Promise<void> => {
  await passed(1000);
};

/** The confirmation's Confirm button. */
const confirmButton = (): HTMLButtonElement => {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("[role='dialog'] button"),
  ].find((each) => each.textContent.trim() === "Confirm");
  if (!button) {
    throw new TypeError("No Confirm button");
  }
  return button;
};

/** Whether Confirm can be pressed. */
const confirmOn = (): boolean => {
  const button = confirmButton();
  return !button.disabled && button.getAttribute("aria-disabled") !== "true";
};

/** A pointer's click, as it ends a press. */
const pointerClick = (): MouseEvent =>
  new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });

/** A key typed where focus is. */
const typed = async (key: string): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true })
    );
    await Promise.resolve();
  });
  await settle();
};

/** Presses Escape where focus is. */
const escape = async (): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settle();
};

/** What has focus: the card's heading, or a button's words. */
const focused = (): string => {
  const active = document.activeElement;
  if (active?.matches("[data-item-heading]") === true) {
    return `heading: ${active.textContent.trim()}`;
  }
  return active?.textContent.trim() ?? "";
};

/** A review of `approved` that asks the person to confirm it. */
const reviewing = async (_id: string, answer: { approved: boolean }) =>
  await Promise.resolve({ state: "review", decision: asked, response: answer });

/** What the person sees of the card. */
const seen = () => {
  const text = document.body.textContent;
  return {
    prompt: text.includes(prompt),
    about: text.includes("Globex"),
    note: text.includes(note),
    uncheckedNote: text.includes(uncheckedNote),
    // A comment can be added: its box, or the button that opens it.
    comment:
      document.querySelector("textarea") !== null ||
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent.trim() === "Add a comment"
      ),
    buttons: answerButtons(),
  };
};

describe("a decision's card, its ask withheld while it is open", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("names the workflow it comes from, unless the place around it already does", async () => {
    await shown({});
    const alone = document.body.textContent.includes("invoices");
    act(() => {
      root?.unmount();
    });
    await shown({}, false);

    expect({
      alone,
      named: document.body.textContent.includes("invoices"),
      about: seen().about,
    }).toStrictEqual({ alone: true, named: false, about: true });
  });

  it("shows the decision as core serves it now once an approval is refused: the prompt gone, the note, Decline alone", async () => {
    await shown({
      review: async (_id: string, answer: { approved: boolean }) => {
        if (answer.approved) {
          throw decisionErrors.create("decision.withheld");
        }
        return await Promise.resolve({
          state: "review",
          decision: withheld,
          response: answer,
        });
      },
      get: async () => await Promise.resolve(withheld),
    });
    const before = seen();

    await press("Approve");

    expect({ before, after: seen() }).toStrictEqual({
      before: {
        prompt: true,
        about: true,
        note: false,
        uncheckedNote: false,
        comment: true,
        buttons: ["Decline", "Approve"],
      },
      // Its comment stays: a reason for declining goes with the answer.
      after: {
        prompt: false,
        about: false,
        note: true,
        uncheckedNote: false,
        comment: true,
        buttons: ["Decline"],
      },
    });
  });

  it("shows what a review serves: a rejection reviewed once the ask is withheld shows the withheld decision behind its dialog", async () => {
    await shown({
      review: async (_id: string, answer: { approved: boolean }) =>
        await Promise.resolve({
          state: "review",
          decision: withheld,
          response: answer,
        }),
      get: async () => await Promise.resolve(withheld),
    });

    await press("Decline");

    expect(seen()).toStrictEqual({
      prompt: false,
      about: false,
      note: true,
      uncheckedNote: false,
      comment: true,
      buttons: ["Decline"],
    });
  });

  it("takes no answer while what it asks can't be checked, and shows it again once a read can", async () => {
    let checkable = false;
    await shown({
      review: async () => {
        await Promise.resolve();
        throw decisionErrors.create("decision.unavailable");
      },
      get: async () => await Promise.resolve(checkable ? asked : unchecked),
    });

    await press("Approve");
    const outage = seen();
    checkable = true;
    await press("Try again");

    expect({ outage, after: seen() }).toStrictEqual({
      outage: {
        prompt: false,
        about: false,
        note: false,
        uncheckedNote: true,
        comment: false,
        buttons: [],
      },
      after: {
        prompt: true,
        about: true,
        note: false,
        uncheckedNote: false,
        comment: true,
        buttons: ["Decline", "Approve"],
      },
    });
  });

  it("shows the decision as core serves it once a confirmed approval is refused: the prompt gone, the note, Decline alone", async () => {
    // The confirmation's delay, on the test's own clock.
    vi.useFakeTimers({ toFake: confirmClock });
    await shown({
      review: async (_id: string, answer: { approved: boolean }) =>
        await Promise.resolve({
          state: "review",
          decision: asked,
          response: answer,
        }),
      confirm: async () => {
        await Promise.resolve();
        throw decisionErrors.create("decision.withheld");
      },
      get: async () => await Promise.resolve(withheld),
    });

    await press("Approve");
    await pastDelay();
    await press("Confirm");

    expect(seen()).toStrictEqual({
      prompt: false,
      about: false,
      note: true,
      uncheckedNote: false,
      comment: true,
      buttons: ["Decline"],
    });
  });

  it("shows nothing of what it asked, and takes no answer, once it can't be read again after a refusal", async () => {
    await shown({
      review: async () => {
        await Promise.resolve();
        throw decisionErrors.create("decision.withheld");
      },
      get: async () => {
        await Promise.resolve();
        throw new Error("Core can't be reached");
      },
    });

    await press("Approve");
    const refused = seen();
    // Why it was refused, until trying again says why that failed.
    const why = document.body.textContent.includes("you can only reject it");
    await press("Try again");

    const unreadable = {
      prompt: false,
      about: false,
      note: false,
      uncheckedNote: true,
      comment: false,
      buttons: [],
    };
    expect({
      refused,
      why,
      tried: seen(),
    }).toStrictEqual({ refused: unreadable, why: true, tried: unreadable });
  });

  it("shows the decision a fresh load gives, not the one it was given before", async () => {
    const revised: DecisionView = {
      ...asked,
      description: "Pay Initech the 12,000 it asked for?",
      revision: "revision-revised",
    };
    const page = await shown({});

    await page.give(revised);
    const text = document.body.textContent;

    expect({
      revised: text.includes("Pay Initech the 12,000 it asked for?"),
      before: text.includes(prompt),
    }).toStrictEqual({ revised: true, before: false });
  });
});

describe("focus on a decision's card as it is answered", () => {
  beforeEach(() => {
    // The confirmation's delay, on the test's own clock.
    vi.useFakeTimers({ toFake: confirmClock });
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("stays on the card's heading while a confirmed approval is on its way, and once it is recorded", async () => {
    const { promise: through, resolve } = Promise.withResolvers<boolean>();
    await shown({
      review: reviewing,
      confirm: async () => {
        await through;
        return { confirmation: "confirmation-1" };
      },
      answer: async () =>
        await Promise.resolve({
          ...asked,
          status: "approved",
          decided: {
            by: { userId: "user-1", name: "Max" },
            at: "2026-11-20T08:30:00.000Z",
          },
        }),
    });

    await press("Approve");
    await pastDelay();
    await press("Confirm");
    const onItsWay = focused();
    await act(async () => {
      resolve(true);
      await Promise.resolve();
    });
    await settle();

    expect({
      onItsWay,
      recorded: focused(),
      outcome: document.body.textContent.includes("Approved by Max"),
    }).toStrictEqual({
      onItsWay: `heading: ${prompt}`,
      recorded: `heading: ${prompt}`,
      outcome: true,
    });
  });

  it("stays on the card's heading once a confirmed approval is refused", async () => {
    await shown({
      review: reviewing,
      confirm: async () => {
        await Promise.resolve();
        throw decisionErrors.create("decision.withheld");
      },
      get: async () => await Promise.resolve(withheld),
    });

    await press("Approve");
    await pastDelay();
    await press("Confirm");

    expect({
      focus: focused(),
      refused: document.body.textContent.includes(note),
    }).toStrictEqual({
      focus: `heading: ${withheld.description}`,
      refused: true,
    });
  });

  it("goes back to Approve on Cancel, and to Decline on Escape", async () => {
    await shown({ review: reviewing });

    await press("Approve");
    // Cancel takes no wait.
    await press("Cancel");
    const cancelled = focused();
    await press("Decline");
    await escape();

    expect({ cancelled, escaped: focused() }).toStrictEqual({
      cancelled: "Approve",
      escaped: "Decline",
    });
  });
});

describe("a decision's confirmation", () => {
  beforeEach(() => {
    // The confirmation's delay, on the test's own clock.
    vi.useFakeTimers({ toFake: confirmClock });
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("keeps Confirm off while the person keeps typing, and turns it on once they stopped for its delay", async () => {
    const confirmed: unknown[] = [];
    await shown({
      review: reviewing,
      confirm: async (...args: unknown[]) => {
        confirmed.push(args);
        return await Promise.resolve({ confirmation: "confirmation-1" });
      },
      answer: async () =>
        await Promise.resolve({ ...asked, status: "approved" }),
    });

    await press("Approve");
    const typing: boolean[] = [];
    for (const key of ["P", "a", "y", "s"]) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another
      await passed(600);
      // oxlint-disable-next-line no-await-in-loop -- one key after another
      await typed(key);
      typing.push(confirmOn());
    }
    await passed(999);
    const almost = confirmOn();
    await passed(1);
    const stopped = confirmOn();
    await press("Confirm");

    expect({
      typing,
      almost,
      stopped,
      confirmed: confirmed.length,
    }).toStrictEqual({
      typing: [false, false, false, false],
      almost: false,
      stopped: true,
      confirmed: 1,
    });
  });

  it("records nothing for a click whose press began while Confirm was disabled, as an App's page could time it", async () => {
    const confirmed: unknown[] = [];
    await shown({
      review: reviewing,
      confirm: async (...args: unknown[]) => {
        confirmed.push(args);
        return await Promise.resolve({ confirmation: "confirmation-1" });
      },
      answer: async () =>
        await Promise.resolve({ ...asked, status: "approved" }),
    });
    await press("Approve");
    const confirm = confirmButton();
    /** A pointer's press of Confirm, or its release as a click. */
    const pointer = async (event: Event): Promise<void> => {
      await act(async () => {
        confirm.dispatchEvent(event);
        await Promise.resolve();
      });
      await settle();
    };

    await pointer(new PointerEvent("pointerdown", { bubbles: true }));
    await passed(1100);
    await pointer(pointerClick());
    const refused = { open: confirm.isConnected, confirmed: confirmed.length };
    // A press begun once Confirm is enabled counts.
    await pointer(new PointerEvent("pointerdown", { bubbles: true }));
    await pointer(pointerClick());

    expect({ refused, confirmed: confirmed.length }).toStrictEqual({
      refused: { open: true, confirmed: 0 },
      confirmed: 1,
    });
  });
});
