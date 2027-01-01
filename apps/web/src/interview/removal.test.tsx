// @vitest-environment happy-dom
import type {
  InterviewDeleted,
  InterviewProgress,
  InterviewSession,
  InterviewWithdrawal,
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { leaveInterview } from "./api.ts";
import { holdInterview, releaseInterview } from "./kept.ts";
import { InterviewPage } from "./page.tsx";
import { ResearchContext } from "./research.tsx";
import type { Research } from "./research.tsx";
import {
  askedNames,
  coreFailing,
  reachFakeInterview,
} from "./test-interview.ts";
import type { Asked } from "./test-interview.ts";

// Deleting and withdrawing on the interview page (GRA-329, GRA-1790),
// against core's interview faked as it answers the page: each is done at once,
// and the page says exactly what is true then. While what the Brain kept
// of the interview is still being removed (core's answer says
// `removing`), it says so, never that nothing is kept or used. Someone
// who can't hold the button deletes by two presses instead, each asking
// first.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** An interview they finished, having taken part. */
const finished: InterviewProgress = {
  person: "completed",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What starts one?" },
    { from: "person", text: "A ticket." },
  ],
  facts: [],
  phase: "result",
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
  progress: finished,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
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

/** The button with `label` as its words, or as the end of its name when it is an icon alone ("Hold to delete my interview"). */
const buttonNamed = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent === label ||
      (each.textContent === "" &&
        (each.getAttribute("aria-label") ?? "")
          .toLowerCase()
          .endsWith(label.toLowerCase()))
  );

const text = (): string => document.body.textContent ?? "";

/** The yes of the delete button's own question, which a press let go at once opens. */
const yes = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    '[data-agent-confirm="Delete my interview"]'
  );

/** What the page asked core to do, in turn: its calls. */
let asked: Asked[] = [];

/**
 * The page, on a faked core whose delete or withdrawal answers `removed`
 * (neither, without one),
 * opened as `opened` says (the link's session, as core answered it), once
 * `ready` says it stands.
 */
const shown = async (
  removed: InterviewDeleted | InterviewWithdrawal | null,
  opened: InterviewSession = session,
  ready: () => boolean = () => buttonNamed("Delete my interview") !== undefined,
  options: { saveFails?: boolean; research?: Research | null } = {}
): Promise<void> => {
  // Nothing else the page asks for reaches a network.
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      await Promise.resolve();
      throw new TypeError("Failed to fetch");
    })
  );
  ({ asked } = reachFakeInterview({
    ...(removed !== null && "deleted" in removed
      ? { delete: async () => await Promise.resolve(removed) }
      : {}),
    ...(removed !== null && "withdrawn" in removed
      ? { withdraw: async () => await Promise.resolve(removed) }
      : {}),
    save: async () => {
      if (options.saveFails === true) {
        await Promise.resolve();
        throw coreFailing();
      }
      return await Promise.resolve({ saved: true, version: 2 });
    },
  }));
  holdInterview({
    kind: "own",
    version: 1,
    progress: finished,
  });
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <ResearchContext value={options.research ?? null}>
        <InterviewPage session={opened} />
      </ResearchContext>
    ),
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
  await until(ready, "the page");
};

/** Opened again, as a reload does, after they withdrew: as core says now. */
const reopened = async (removing: boolean): Promise<void> => {
  await shown(null, { ...session, withdrawn: true, removing });
};

/** Holds the delete button for its four seconds, then presses `choice`. */
const choose = async (
  choice: "Delete it" | "Withdraw instead"
): Promise<void> => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await act(async () => {
    buttonNamed("Delete my interview")?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true })
    );
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(4000);
    await Promise.resolve();
  });
  await until(() => buttonNamed(choice) !== undefined, choice);
  await act(async () => {
    buttonNamed(choice)?.click();
    await Promise.resolve();
  });
};

const deletes = (): number =>
  askedNames(asked).filter((method) => method === "delete").length;

const removeMessageButton = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((button) =>
    (button.getAttribute("aria-label") ?? "").startsWith("Remove your message")
  );

const removeFirstLine = async (): Promise<void> => {
  await act(async () => {
    buttonNamed("Read or download our talk")?.click();
    await Promise.resolve();
  });
  await until(() => removeMessageButton() !== undefined, "remove button");
  await act(async () => {
    removeMessageButton()?.click();
    await Promise.resolve();
  });
  await until(() => buttonNamed("Remove") !== undefined, "confirm remove");
  await act(async () => {
    buttonNamed("Remove")?.click();
    await Promise.resolve();
  });
};

describe("deleting and withdrawing on the interview page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    asked = [];
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("says what the Brain kept is being removed while core says it still is, never that nothing is used", async () => {
    await shown({
      withdrawn: true,
      at: "2026-11-16T10:00:00.000Z",
      removing: true,
    });
    await choose("Withdraw instead");
    await until(() => text().includes("You withdrew."), "the withdrawal");
    expect({
      removing: text().includes(
        "You withdrew. What the Brain kept of it is being removed."
      ),
      nothingUsed: text().includes("Nothing you said is used from now on."),
    }).toStrictEqual({ removing: true, nothingUsed: false });
  });

  it("says nothing they said is used once core removed it all", async () => {
    await shown({ withdrawn: true, at: "2026-11-16T10:00:00.000Z" });
    await choose("Withdraw instead");
    await until(() => text().includes("You withdrew."), "the withdrawal");
    expect({
      removing: text().includes("What the Brain kept of it is being removed."),
      nothingUsed: text().includes(
        "You withdrew. Nothing you said is used from now on."
      ),
    }).toStrictEqual({ removing: false, nothingUsed: true });
  });

  it("says what the Brain kept is being removed after a delete while core says it still is, never that nothing is kept", async () => {
    await shown({ deleted: true, removing: true });
    await choose("Delete it");
    await until(() => text().includes("Deleted."), "the deletion");
    expect({
      removing: text().includes(
        "Deleted. What the Brain kept of it is being removed."
      ),
      nothingKept: text().includes("Nothing you said is kept."),
    }).toStrictEqual({ removing: true, nothingKept: false });
  });

  it("deletes by two presses for someone who can't hold the button, each asking first", async () => {
    await shown({ deleted: true });
    // A press let go at once: it asks, and deletes nothing.
    await act(async () => {
      buttonNamed("Delete my interview")?.click();
      await Promise.resolve();
    });
    await until(() => yes() !== null, "the button's question");
    const first = deletes();
    await act(async () => {
      yes()?.click();
      await Promise.resolve();
    });
    // Then the page's own question, with what is lost.
    await until(
      () => buttonNamed("Delete it") !== undefined,
      "the page's question"
    );
    const second = {
      deletes: deletes(),
      asks: text().includes("Delete your interview?"),
    };
    await act(async () => {
      buttonNamed("Delete it")?.click();
      await Promise.resolve();
    });
    await until(() => text().includes("Deleted."), "the deletion");

    expect({ first, second, deletes: deletes() }).toStrictEqual({
      first: 0,
      second: { deletes: 0, asks: true },
      deletes: 1,
    });
  });

  it("says nothing they said is kept once core removed it all", async () => {
    await shown({ deleted: true });
    await choose("Delete it");
    await until(() => text().includes("Deleted."), "the deletion");
    expect({
      removing: text().includes("What the Brain kept of it is being removed."),
      nothingKept: text().includes("Deleted. Nothing you said is kept."),
    }).toStrictEqual({ removing: false, nothingKept: true });
  });

  it("still says what the Brain kept is being removed when the page opens again while core says it is", async () => {
    await reopened(true);
    expect({
      removing: text().includes(
        "You withdrew. What the Brain kept of it is being removed."
      ),
      nothingUsed: text().includes("Nothing you said is used from now on."),
    }).toStrictEqual({ removing: true, nothingUsed: false });
  });

  it("says nothing they said is used when the page opens again once core removed it all", async () => {
    await reopened(false);
    expect({
      removing: text().includes("What the Brain kept of it is being removed."),
      nothingUsed: text().includes(
        "You withdrew. Nothing you said is used from now on."
      ),
    }).toStrictEqual({ removing: false, nothingUsed: true });
  });

  it("only reads once its 7 days are over: nothing to add, rate or delete, and a calm note saying so", async () => {
    await shown(null, { ...session, readOnly: true }, () =>
      text().includes("The 7 days to add something or delete it have passed.")
    );
    expect({
      add: buttonNamed("Forgot something? Add it") !== undefined,
      delete: buttonNamed("Delete my interview") !== undefined,
      asked,
    }).toStrictEqual({ add: false, delete: false, asked: [] });
  });

  it("no longer offers deleting after a withdrawal once its 7 days are over", async () => {
    await shown(null, { ...session, withdrawn: true, readOnly: true }, () =>
      text().includes("You withdrew.")
    );
    expect({
      read: text().includes("It stays here for you to read."),
      offered: text().includes("You can still delete it."),
      delete: buttonNamed("Delete my interview") !== undefined,
    }).toStrictEqual({ read: true, offered: false, delete: false });
  });

  it("shows the save warning when removing a line fails to save on both withdrawal screens", async () => {
    await shown(
      null,
      { ...session, withdrawn: true },
      () => text().includes("You withdrew."),
      { saveFails: true }
    );
    await removeFirstLine();
    await until(
      () => text().includes("Not saved yet. Trying again."),
      "withdrawn save warning"
    );
    const withdrawnWarning = text().includes("Not saved yet. Trying again.");

    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    document.body.replaceChildren();

    const endedResearch: Research = {
      locale: "en",
      expiresAt: Date.parse("2026-12-31T10:00:00Z"),
      recording: {
        available: true,
        ended: true,
        chosen: false,
        on: false,
        training: "off",
        withdrawTraining: async () => {
          await Promise.resolve();
        },
        removeLegacyAudio: async () => {
          await Promise.resolve();
        },
        participate: async () =>
          await Promise.resolve({
            participating: true,
            notice: 1,
            at: "2026-12-31T00:00:00Z",
          }),
        halt: () => {},
        retry: () => {},
      },
      screens: {
        Consent: () => null,
        RecordingHeld: () => null,
        RecordingSign: () => null,
        Privacy: () => null,
      },
    };
    await shown(
      null,
      session,
      () => text().includes("You stopped taking part"),
      { saveFails: true, research: endedResearch }
    );
    await removeFirstLine();
    await until(
      () => text().includes("Not saved yet. Trying again."),
      "left research save warning"
    );
    const leftResearchWarning = text().includes("Not saved yet. Trying again.");

    expect({ withdrawnWarning, leftResearchWarning }).toStrictEqual({
      withdrawnWarning: true,
      leftResearchWarning: true,
    });
  });
});
