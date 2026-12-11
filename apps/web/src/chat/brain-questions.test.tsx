// @vitest-environment happy-dom
import type { Gap } from "@grasp-os/shared/brain";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import type { Identity } from "@grasp-os/shared/rpc";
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
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { BrainQuestions } from "./brain-questions.tsx";

// The brain's open questions in its chat, against core's brain as the page
// reaches it over RPC, faked: a closed question isn't shown; a member
// answers in their own words; only the company's admins ask the owner, or
// close a question without an answer; a refusal is said and the draft
// kept, and an ask nobody could receive is said and shows nothing as
// asked. Once one is dealt with, the questions that move up into its place
// hold Ask and Close a moment.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const open: Gap = {
  id: "gap-open",
  step: "notAsked",
  question: "How many invoices come in a month?",
  owner: "Head of finance",
  sourceId: "src-1",
  about: [],
  // A reader with no title on the staff list may answer it, unsigned.
  signedAs: { onlyHolder: false },
};
const closed: Gap = {
  id: "gap-closed",
  step: "answered",
  question: "Who approves a refund?",
  owner: "Head of finance",
  sourceId: "src-1",
  about: [],
  closedAt: "2026-10-21",
  answer: "Ann",
};

type Who = Pick<Identity, "role">;

/** A code core refuses a question's change with. */
type BrainGapCode = Parameters<typeof brainGapErrors.create>[0];

/**
 * Shows `gaps` to `who`, on a core that refuses with `refusal`; read
 * again once one changed, as the brain chat does.
 */
const shown = async (gaps: Gap[], who: Who, refusal?: BrainGapCode) => {
  const calls: string[] = [];
  const changed: number[] = [];
  let current = gaps;
  const refuse = (): void => {
    if (refusal !== undefined) {
      throw brainGapErrors.create(refusal);
    }
  };
  const change = (id: string, to: Partial<Gap>): void => {
    current = current.map((gap) => (gap.id === id ? { ...gap, ...to } : gap));
  };
  const brain = {
    answerGap: async (id: string, answer: string) => {
      await Promise.resolve();
      calls.push(`answer ${id}: ${answer}`);
      refuse();
      change(id, { closedAt: "2026-11-25", answer });
    },
    askAboutGap: async (id: string) => {
      await Promise.resolve();
      calls.push(`ask ${id}`);
      refuse();
      change(id, { askedAt: "2026-11-25" });
    },
    closeGap: async (id: string) => {
      await Promise.resolve();
      calls.push(`close ${id}`);
      refuse();
      change(id, { closedAt: "2026-11-25" });
    },
  };
  const Questions = () => {
    const [read, setRead] = useState(gaps);
    return (
      <BrainQuestions
        gaps={read}
        identity={who}
        onChanged={() => {
          changed.push(1);
          setRead(current);
        }}
      />
    );
  };
  const core = {
    withSession: async <T,>(
      action: (session: { brain: typeof brain }) => Promise<T>
    ): Promise<T> => await action({ brain }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: Questions,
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
  return { calls, changed };
};

/** The buttons shown, by label. */
const buttons = (): string[] =>
  [...document.querySelectorAll("button")].map((each) => each.textContent);

/** Presses the button labelled `label`. */
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (each) => each.textContent === label
  );
  if (!button) {
    throw new TypeError(`No button ${label}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

/** Types `text` into the answer box. */
const write = async (text: string): Promise<void> => {
  const box = document.querySelector("textarea");
  if (!box) {
    throw new TypeError("No answer box");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe(BrainQuestions, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lets a member answer an open question in their own words, and shows no closed one", async () => {
    const { calls, changed } = await shown([closed, open], { role: "user" });
    const before = {
      text: document.body.textContent,
      buttons: buttons(),
    };

    await press("Answer");
    await write("About 400.");
    await press("Send answer");

    expect({
      closedShown: before.text.includes(closed.question),
      openShown: before.text.includes(open.question),
      buttons: before.buttons,
      calls,
      changed: changed.length,
    }).toStrictEqual({
      closedShown: false,
      openShown: true,
      buttons: ["Answer"],
      calls: ["answer gap-open: About 400."],
      changed: 1,
    });
  });

  it("offers no Answer on a question core says the reader can't answer, as for Grasp's staff", async () => {
    const { signedAs: _signature, ...unanswerable } = open;
    await shown([unanswerable], { role: "admin" });

    expect(buttons()).toStrictEqual([
      "Ask Head of finance",
      "Close without an answer",
    ]);
  });

  it("lets the company's admin have the owner asked, once", async () => {
    const { calls } = await shown(
      [open, { ...open, id: "gap-asked", askedAt: "2026-10-21" }],
      { role: "admin" }
    );
    const before = buttons();

    await press("Ask Head of finance");

    expect({ before, calls }).toStrictEqual({
      before: [
        "Answer",
        "Ask Head of finance",
        "Close without an answer",
        "Answer",
        "Close without an answer",
      ],
      calls: ["ask gap-open"],
    });
  });

  it("lets the company's admin close a question without an answer, which a member can't", async () => {
    const { calls, changed } = await shown([open], { role: "admin" });

    await press("Close without an answer");
    const admin = { calls: [...calls], changed: changed.length };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown([open], { role: "user" });

    expect({ admin, member: buttons() }).toStrictEqual({
      admin: { calls: ["close gap-open"], changed: 1 },
      member: ["Answer"],
    });
  });

  it("holds Ask and Close of the question that moved into the place of one just closed, a moment", async () => {
    const next: Gap = {
      ...open,
      id: "gap-next",
      question: "Who signs a quote?",
    };
    const { calls } = await shown([open, next], { role: "admin" });
    await press("Close without an answer");
    const close = [...document.querySelectorAll("button")].find(
      (each) => each.textContent === "Close without an answer"
    );
    const moved = {
      shown: document.body.textContent.includes(next.question),
      held: close?.getAttribute("aria-disabled") === "true",
      said: document.querySelector(
        `[id="${close?.getAttribute("aria-describedby") ?? ""}"]`
      )?.textContent,
    };
    // The second press of a double click, on what is now under the pointer.
    await press("Close without an answer");
    const pressedInThePause = [...calls];
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      // Longer than the pause (answer-pause.tsx).
      setTimeout(() => {
        resolve(true);
      }, 1100);
      await promise;
    });
    await press("Close without an answer");

    expect({ moved, pressedInThePause, calls }).toStrictEqual({
      moved: {
        shown: true,
        held: true,
        said: "You can answer this in a moment.",
      },
      pressedInThePause: ["close gap-open"],
      calls: ["close gap-open", "close gap-next"],
    });
  });

  it("says why core didn't ask when nobody holds the role, and changes nothing", async () => {
    const { changed } = await shown(
      [open],
      { role: "admin" },
      "brain.gap_no_owner"
    );

    await press("Ask Head of finance");

    expect({
      said: document.body.textContent.includes(
        "Nobody in this role can sign in to Grasp yet"
      ),
      changed: changed.length,
      still: buttons(),
    }).toStrictEqual({
      said: true,
      changed: 0,
      still: ["Answer", "Ask Head of finance", "Close without an answer"],
    });
  });

  it("shows nothing when no question is open", async () => {
    await shown([closed], { role: "user" });

    expect(document.body.textContent).toBe("");
  });

  it("says why core refused an answer, and keeps what was written", async () => {
    const { changed } = await shown(
      [open],
      { role: "user" },
      "brain.gap_closed"
    );

    await press("Answer");
    await write("About 400.");
    await press("Send answer");

    expect({
      said: document.body.textContent.includes(
        "This question is already closed."
      ),
      kept: document.querySelector("textarea")?.value,
      changed: changed.length,
    }).toStrictEqual({ said: true, kept: "About 400.", changed: 0 });
  });
});
