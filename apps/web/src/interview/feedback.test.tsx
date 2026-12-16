// @vitest-environment happy-dom
import type {
  InterviewApi,
  InterviewProgress,
  InterviewSaved,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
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

import { leaveInterview } from "./api.ts";
import {
  approveWhenKept,
  holdInterview,
  keepNow,
  releaseInterview,
  update,
} from "./kept.ts";
import { InterviewPage } from "./page.tsx";
import { approved } from "./progress.ts";
import {
  coreFailing,
  reachFakeInterview,
  refusedWith,
} from "./test-interview.ts";

// What they write with their rating at the end of the interview, against
// core's interview faked as it answers the page (test-interview.ts). Core takes their words only once
// it keeps the interview completed (`interview.invalid` before), and the
// save of their agreeing may still be on its way, or waiting behind
// another, as they send them: the page has core keep it first, once, and
// says so at once when it can't, in core's words when core refused it for
// good. Their words go once however often they press, and stand when they
// add something and agree again. The page's clock is faked: `until` moves
// it on as it looks (vi.waitFor does), `settled` never does, so what
// `settled` sees came without waiting on any timer (kept.ts's pause before
// a save, or its wait to try again).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** He read it back and they are about to agree. */
const readBack: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What starts one?" },
    { from: "person", text: "A ticket." },
  ],
  facts: [
    {
      id: "f1",
      tag: "step",
      text: "You work through tickets.",
      record: "Work through tickets.",
    },
  ],
  phase: "readback",
  wants: "end",
  startedAt: 1,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: true,
  readOnly: false,
  progress: readBack,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};

/** A save as faked core answers it, from what it was sent; one that fails throws, as core's call does. */
type SaveAnswer = (progress: InterviewProgress) => Promise<InterviewSaved>;

/**
 * Core as faked here: whether it keeps the interview completed
 * (`completedAt`), the words it keeps, what the page asked of it in turn,
 * and how it answers each save.
 */
const core: {
  completed: boolean;
  feedback: string | null;
  asked: string[];
  saves: SaveAnswer[];
} = { completed: false, feedback: null, asked: [], saves: [] };

/** Kept as core keeps a save: from then on it holds whether it was completed. */
const keeps: SaveAnswer = async (progress) => {
  await Promise.resolve();
  core.completed ||= progress.person === "completed";
  return { saved: true, version: 2 };
};

/** Core's interview as faked here: each call noted in `core.asked`, as core answers it. */
const interview: Partial<InterviewApi> = {
  save: async ({ progress }) => {
    core.asked.push("save");
    // Each save in turn as the test says, then kept.
    const answers = core.saves.shift() ?? keeps;
    return await answers(progress);
  },
  approve: async () => {
    core.asked.push("approve");
    await Promise.resolve();
    return {
      approved: true,
      receipt: "receipt",
      at: "2026-12-04T10:01:00.000Z",
    };
  },
  giveFeedback: async (words) => {
    core.asked.push("feedback");
    await Promise.resolve();
    if (!core.completed) {
      throw refusedWith("interview.invalid");
    }
    core.feedback = words === "" ? null : words;
    return { feedback: core.feedback };
  },
};

/** A save that waits for `go` before core answers it as `then` does: kept, unless said otherwise. */
const held = (
  then: SaveAnswer = keeps
): { answers: SaveAnswer; go: () => void } => {
  const { promise, resolve } = Promise.withResolvers<null>();
  return {
    answers: async (progress) => {
      await promise;
      return await then(progress);
    },
    go: () => {
      resolve(null);
    },
  };
};

/** Core can't keep a save just now. */
const unavailable: SaveAnswer = async () => {
  await Promise.resolve();
  throw coreFailing();
};

/** Core refuses for good: the interviews are over. */
const closedForGood: SaveAnswer = async () => {
  await Promise.resolve();
  throw refusedWith("interview.closed");
};

/**
 * Waits until `ready` says so, React's updates flushed at each look. Fails
 * with `what` when it doesn't come.
 */
const until = async (ready: () => boolean, what: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      if (!ready()) {
        throw new Error(`Still waiting for ${what}`);
      }
    },
    { timeout: 2000, interval: 5 }
  );
};

/**
 * Waits until `ready` says so with the clock standing still: only what
 * follows at once is flushed, React's updates with it. Fails with `what`
 * when it doesn't come.
 */
const settled = async (ready: () => boolean, what: string): Promise<void> => {
  for (let look = 0; look < 100; look += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each look waits for the one before
    await act(async () => {
      await Promise.resolve();
    });
    if (ready()) {
      return;
    }
  }
  throw new Error(`Never came, with the clock standing still: ${what}`);
};

const text = (): string => document.body.textContent ?? "";

/** What the bar at the top says now, or null while it is closed. */
const bar = (): string | null => {
  const shown = document.querySelector("[data-slot='top-error']");
  return shown === null || shown.hasAttribute("inert")
    ? null
    : shown.textContent;
};

const barSays = (words: string): boolean => bar()?.includes(words) === true;

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent === name || each.getAttribute("aria-label") === name
  );

const rating = (name: string) =>
  document.querySelector<HTMLInputElement>(
    `[role="radiogroup"] input[type="radio"][aria-label="${name}"]`
  );

const sendButton = (): HTMLButtonElement | undefined => button("Send");

/** Whether their words are on their way: the button says so. */
const sending = (): boolean =>
  sendButton()?.getAttribute("aria-busy") === "true";

/** The box for their words: not the language menu's hidden one. */
const field = (): HTMLTextAreaElement => {
  const box = document.querySelector<HTMLTextAreaElement>(
    "form textarea:not([aria-hidden='true'])"
  );
  if (box === null) {
    throw new TypeError("No box for their words");
  }
  return box;
};

const count = (action: string): number =>
  core.asked.filter((each) => each === action).length;

const refusedAsInvalid = (): boolean =>
  text().includes("That isn't something an interview takes.");

const notSavedYet =
  "Your interview isn’t saved yet, so your words weren’t sent. Try again in a moment.";

/** They agree to the read-back, as the conversation's end does. */
const agree = (): void => {
  act(() => {
    update(approved);
    approveWhenKept();
  });
};

/** The page on the interview held as `progress`, once his thanks stand. */
const opened = async (
  progress: InterviewProgress,
  before: () => void = () => {}
): Promise<void> => {
  // Nothing else the page asks for reaches a network.
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      await Promise.resolve();
      throw new TypeError("Failed to fetch");
    })
  );
  reachFakeInterview(interview);
  holdInterview({ kind: "own", version: 1, progress });
  before();
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <InterviewPage session={{ ...session, progress }} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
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
  await until(() => text().includes("Thank you, Oli."), "his thanks");
};

/** They press the face named `face`, then write `words` in the box it opens. */
const rateAndWrite = async (face: string, words: string): Promise<void> => {
  await act(async () => {
    rating(face)?.click();
    await Promise.resolve();
  });
  await until(() => sendButton() !== undefined, "the box");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field(), words);
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const pressSend = async (): Promise<void> => {
  await act(async () => {
    sendButton()?.click();
    await Promise.resolve();
  });
};

/** Enter in the box, as a key is pressed: no flush of its own. */
const enter = (): void => {
  field().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
    })
  );
};

/** Enter in the box, which sends it too. */
const pressEnter = async (): Promise<void> => {
  await act(async () => {
    enter();
    await Promise.resolve();
  });
};

describe("their words with the rating, at the end of the interview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    core.completed = false;
    core.feedback = null;
    core.asked.length = 0;
    core.saves.length = 0;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps the comment while changing the score on the thank-you card", async () => {
    core.completed = true;
    await opened(approved(readBack));
    await rateAndWrite("Okay", "More time please");
    const good = rating("Good");
    await act(async () => {
      good?.focus();
      good?.click();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(good);
    expect(good?.checked).toBeTruthy();
    expect(rating("Okay")?.checked).toBeFalsy();
    expect(field().value).toBe("More time please");
  });

  it("sends them once core keeps it completed, though the save of their agreeing waits behind another, and only once however often they press", async () => {
    // A save of a line on its way, then they agree: that save waits behind it.
    const first = held();
    core.saves.push(first.answers);
    await opened(readBack, () => {
      act(() => {
        update((was) => ({
          ...was,
          lines: [...was.lines, { from: "person", text: "Then a review." }],
        }));
        keepNow();
      });
      agree();
    });
    await rateAndWrite("Good", "Quicker please");
    await pressSend();
    await pressEnter();
    await pressSend();
    const whileSaving = {
      feedbacks: count("feedback"),
      busy: sendButton()?.getAttribute("aria-busy") ?? null,
    };

    first.go();
    // Sent at once, with the clock standing still: never after the pause
    // before a save (kept.ts, 400 ms).
    await settled(() => core.feedback !== null, "their words kept");
    await until(() => sendButton() === undefined, "the box closed");

    expect({
      whileSaving,
      feedbacks: count("feedback"),
      kept: core.feedback,
      refused: refusedAsInvalid(),
    }).toStrictEqual({
      whileSaving: { feedbacks: 0, busy: "true" },
      feedbacks: 1,
      kept: "Quicker please",
      refused: false,
    });
  });

  it("says at once that their words weren't sent while the interview can't be saved, and sends them once it can", async () => {
    core.saves.push(unavailable, unavailable, unavailable);
    await opened(readBack, agree);
    await rateAndWrite("Okay", "It was fine");
    const savesBefore = count("save");
    await pressSend();
    await until(() => text().includes(notSavedYet), "the refusal");
    const offline = {
      saves: count("save") - savesBefore,
      feedbacks: count("feedback"),
      words: field().value,
      busy: sendButton()?.getAttribute("aria-busy") ?? null,
    };

    // Back: one press sends them.
    await pressSend();
    await until(() => core.feedback !== null, "their words kept");

    expect({
      offline,
      feedbacks: count("feedback"),
      kept: core.feedback,
      refused: refusedAsInvalid(),
    }).toStrictEqual({
      offline: { saves: 1, feedbacks: 0, words: "It was fine", busy: null },
      feedbacks: 1,
      kept: "It was fine",
      refused: false,
    });
  });

  it("sends them once the copy kept from another window, completed there, takes this one's place", async () => {
    const { promise, resolve } = Promise.withResolvers<null>();
    core.saves.push(async () => {
      await promise;
      // Another window agreed meanwhile: core keeps its copy, completed.
      core.completed = true;
      return { saved: false, version: 5, progress: approved(readBack) };
    });
    await opened(readBack, agree);
    await rateAndWrite("Great", "Lovely");
    await pressSend();
    const whileSaving = count("feedback");

    resolve(null);
    await until(() => core.feedback !== null, "their words kept");

    expect({
      whileSaving,
      kept: core.feedback,
      refused: refusedAsInvalid(),
    }).toStrictEqual({ whileSaving: 0, kept: "Lovely", refused: false });
  });

  it("sends them once when Send is pressed twice and Enter too, all before the page draws again", async () => {
    core.completed = true;
    await opened(approved(readBack));
    await rateAndWrite("Good", "Quicker please");
    await act(async () => {
      sendButton()?.click();
      sendButton()?.click();
      enter();
      await Promise.resolve();
    });
    await until(() => core.feedback !== null, "their words kept");
    await until(() => !sending(), "the send answered");

    expect({
      feedbacks: count("feedback"),
      kept: core.feedback,
    }).toStrictEqual({ feedbacks: 1, kept: "Quicker please" });
  });

  it("sends them with Enter alone", async () => {
    core.completed = true;
    await opened(approved(readBack));
    await rateAndWrite("Great", "Lovely");
    await pressEnter();
    await until(() => core.feedback !== null, "their words kept");

    expect({
      feedbacks: count("feedback"),
      kept: core.feedback,
    }).toStrictEqual({ feedbacks: 1, kept: "Lovely" });
  });

  it("says at once their words weren't sent when the save on its way can't reach core, sending no other save beside it", async () => {
    const first = held(unavailable);
    core.saves.push(first.answers);
    await opened(readBack, agree);
    await rateAndWrite("Okay", "It was fine");
    await pressSend();
    const savesWhileWaiting = count("save");

    first.go();
    // With the clock standing still, its wait to try again never ends:
    // only a save sent at once would go.
    await settled(
      () => barSays(notSavedYet) || core.feedback !== null,
      "an answer"
    );

    expect({
      saves: count("save") - savesWhileWaiting,
      feedbacks: count("feedback"),
      said: barSays(notSavedYet),
      // Still in the box (none, once sent).
      words:
        document.querySelector<HTMLTextAreaElement>(
          "form textarea:not([aria-hidden='true'])"
        )?.value ?? null,
    }).toStrictEqual({
      saves: 0,
      feedbacks: 0,
      said: true,
      words: "It was fine",
    });
  });

  it("says core's words when it refuses the interview for good, not that it may be saved in a moment", async () => {
    const first = held(closedForGood);
    core.saves.push(first.answers);
    await opened(readBack, agree);
    await rateAndWrite("Okay", "It was fine");
    await pressSend();

    first.go();
    await until(() => !sending(), "the send answered");
    await settled(() => bar() !== null, "the bar");

    expect({
      said: bar(),
      notSavedYet: text().includes(notSavedYet),
      feedbacks: count("feedback"),
    }).toStrictEqual({
      said: "The interviews are over. Thank you for your time.",
      notSavedYet: false,
      feedbacks: 0,
    });
  });

  it("says it again when they closed it and press Send again, still unable to save", async () => {
    core.saves.push(...Array.from({ length: 12 }, () => unavailable));
    await opened(readBack, agree);
    await rateAndWrite("Okay", "It was fine");
    await pressSend();
    await until(() => barSays(notSavedYet), "the refusal");

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          "[data-slot='top-error'] button[aria-label='Close']"
        )
        ?.click();
      await Promise.resolve();
    });
    await until(() => !barSays(notSavedYet), "the refusal put away");

    await pressSend();
    await until(() => barSays(notSavedYet), "the refusal said again");

    expect({
      said: barSays(notSavedYet),
      feedbacks: count("feedback"),
    }).toStrictEqual({ said: true, feedbacks: 0 });
  });

  it("keeps their words when they add something and agree again, never asking for them anew", async () => {
    core.completed = true;
    await opened(approved(readBack));
    await rateAndWrite("Good", "Quicker please");
    await pressSend();
    await until(() => button("Continue") !== undefined, "his thanks for them");
    await act(async () => {
      button("Continue")?.click();
      await Promise.resolve();
    });

    await act(async () => {
      button("Forgot something? Add it")?.click();
      await Promise.resolve();
    });
    await until(() => !text().includes("Thank you, Oli."), "back to add");
    agree();
    await until(() => text().includes("Thank you, Oli."), "his thanks again");

    expect({
      askedAgain: rating("Good") !== null,
      feedbacks: count("feedback"),
      kept: core.feedback,
    }).toStrictEqual({
      askedAgain: false,
      feedbacks: 1,
      kept: "Quicker please",
    });
  });
});
