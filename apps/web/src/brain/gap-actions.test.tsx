// @vitest-environment happy-dom
import type { Gap, Workspace } from "@grasp-os/shared/brain";
import type { Role } from "@grasp-os/shared/roles";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { buildBrain } from "./brain.ts";
import { GapActions } from "./gap-actions.tsx";
import { testWorkspace } from "./test-workspace.ts";

// One of the brain's questions on its note, as the company's admin acts on
// it: an open one closed without an answer, an answered one's answer
// redacted, each only once they confirm, against core's brain faked at the
// session. Anyone else is offered neither: core refuses them too
// (apps/core/test/brain-gaps.test.ts).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const open: Gap = {
  id: "gap-open",
  step: "notAsked",
  question: "Who approves a refund?",
  owner: "Head of finance",
  sourceId: "src-vision",
  about: ["vision"],
};

const answered: Gap = {
  ...open,
  id: "gap-answered",
  step: "answered",
  question: "How many invoices come in?",
  answer: "About 400 a month.",
  answeredBy: "Ada",
  closedAt: "2026-11-20",
};

/** The actions on question `noteId`'s note for someone of `role`: what core was asked. */
const shown = async (noteId: string, role: Role): Promise<string[]> => {
  const asked: string[] = [];
  let gaps: Gap[] = [open, answered];
  /** `id`'s question changed by `change`, as core keeps it and answers it. */
  const changed = async (id: string, change: (gap: Gap) => Gap) => {
    gaps = gaps.map((each) => (each.id === id ? change(each) : each));
    const gap = gaps.find((each) => each.id === id);
    if (gap === undefined) {
      throw new Error(`No question ${id}`);
    }
    return await Promise.resolve(gap);
  };
  const session = {
    brain: {
      closeGap: async (id: string): Promise<Gap> => {
        asked.push(`close ${id}`);
        return await changed(id, (gap) => ({
          ...gap,
          step: "closedUnanswered",
          closedAt: "2026-11-27",
        }));
      },
      // The answer and who gave it go; the question stays closed.
      redactGapAnswer: async (id: string): Promise<Gap> => {
        asked.push(`redact ${id}`);
        return await changed(
          id,
          ({ answer: _answer, answeredAs: _as, answeredBy: _by, ...gap }) => ({
            ...gap,
            step: "answerRemoved",
          })
        );
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute({ component: Outlet });
  // Who is signed in, as the shell has it.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role } }),
    component: Outlet,
  });
  // The brain as its layout read it.
  const brain = createRoute({
    getParentRoute: () => shell,
    path: "brain",
    // The brain as its layout reads it: again after each change.
    loader: () => {
      const workspace: Workspace = { ...testWorkspace(), gaps };
      return {
        state: "ready" as const,
        data: { workspace, brain: buildBrain(workspace) },
      };
    },
    component: Outlet,
  });
  const page = createRoute({
    getParentRoute: () => brain,
    path: "/",
    component: () => <GapActions noteId={noteId} />,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([page])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/brain"] }),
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
  return asked;
};

/** The buttons on the page, by their words. */
const buttons = (): string[] =>
  [...document.querySelectorAll("button")].map((each) =>
    each.textContent.trim()
  );

/** Presses the button whose words start with `words`, in `within`. */
const press = async (words: string, within: ParentNode = document) => {
  await act(async () => {
    [...within.querySelectorAll("button")]
      .find((each) => each.textContent.trim().startsWith(words))
      ?.click();
    await Promise.resolve();
  });
};

/** The open confirmation, if one is open. */
const confirmation = (): Element | null =>
  document.querySelector('[role="alertdialog"]');

const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("the admin's actions on one of the brain's questions", () => {
  afterEach(unmounted);

  it("closes an open question without an answer, and redacts an answered one's answer, each only once confirmed", async () => {
    const closing = await shown(open.id, "admin");
    const offeredOpen = buttons();
    await press("Close without an answer");
    const askedFirst = {
      title: confirmation()?.textContent.includes(
        "Close this question without an answer?"
      ),
      asked: [...closing],
    };
    await press("Close it", confirmation() ?? document);
    const afterClose = buttons();
    unmounted();

    const redacting = await shown(answered.id, "admin");
    const offeredAnswered = buttons();
    await press("Redact the answer");
    const redactAsked = {
      title: confirmation()?.textContent.includes("Redact this answer?"),
      asked: [...redacting],
    };
    await press("Redact it", confirmation() ?? document);

    expect({
      offeredOpen,
      askedFirst,
      closing,
      afterClose,
      offeredAnswered,
      redactAsked,
      redacting,
      afterRedact: buttons(),
    }).toStrictEqual({
      // Nothing to redact on an open one.
      offeredOpen: ["Close without an answer"],
      askedFirst: { title: true, asked: [] },
      closing: [`close ${open.id}`],
      // Read again: closed now, with nothing more to do.
      afterClose: [],
      // A closed one can't be closed again.
      offeredAnswered: ["Redact the answer"],
      // Nothing redacted until the admin confirms.
      redactAsked: { title: true, asked: [] },
      redacting: [`redact ${answered.id}`],
      // Read again: no answer left to redact.
      afterRedact: [],
    });
  });

  it("offers a member neither", async () => {
    await shown(open.id, "user");
    const onOpen = buttons();
    unmounted();
    await shown(answered.id, "user");

    expect({ onOpen, onAnswered: buttons() }).toStrictEqual({
      onOpen: [],
      onAnswered: [],
    });
  });
});
