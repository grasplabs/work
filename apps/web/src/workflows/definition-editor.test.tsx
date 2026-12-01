// @vitest-environment happy-dom
import { draftErrors } from "@grasp-os/shared/drafts";
import { uncheckedProblemCode } from "@grasp-os/shared/workflow-resources";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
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

import { DefinitionEditor } from "./definition-editor.tsx";

// A workflow's definition in its editor, against core's workflow drafts as
// the page reaches them over RPC, faked as core keeps them: each save over
// the revision it read, or refused once another landed since. These start
// from the ways it can fail: a draft core couldn't check, checked again
// while someone else saves, and their save overwritten by a save here.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** Core's draft of one workflow, saved over the revision a save read. */
const fakeDrafts = () => {
  const saved: string[] = ["mine"];
  const unchecked = { now: true };
  const draftAt = (): WorkflowDraft => ({
    revision: saved.length,
    source: saved.at(-1) ?? "",
    problems: unchecked.now
      ? [
          {
            code: uncheckedProblemCode,
            message: "Saved, but not checked yet.",
            pointer: "",
            remedy: "Read the draft again in a moment.",
          },
        ]
      : [],
    diagram: null,
  });
  const workflowResources = {
    draft: async (): Promise<WorkflowDraft> => {
      await Promise.resolve();
      return draftAt();
    },
    edit: async (
      _id: string,
      { revision, source }: { revision: number; source: string }
    ): Promise<WorkflowDraft> => {
      await Promise.resolve();
      if (revision !== saved.length) {
        throw draftErrors.create("draft.conflict");
      }
      saved.push(source);
      return draftAt();
    },
  };
  return { saved, unchecked, draftAt, workflowResources };
};

/** The editor over `drafts`, as its page opened it. */
const opened = async (drafts: ReturnType<typeof fakeDrafts>): Promise<void> => {
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof drafts.workflowResources;
      }) => Promise<T>
    ): Promise<T> =>
      await action({ workflowResources: drafts.workflowResources }),
  };
  const loaded = drafts.draftAt();
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <DefinitionEditor
        loaded={loaded}
        onDraft={() => {
          // The page around it isn't under test.
        }}
        workflow="workflow-1"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
};

const field = (): HTMLTextAreaElement => {
  const found = document.querySelector("textarea");
  if (found === null) {
    throw new TypeError("No definition field");
  }
  return found;
};

/** Types `text` into the field, as a person does. */
const type = async (text: string): Promise<void> => {
  await act(async () => {
    // React tracks the value it set: the element's own setter, as typing
    // goes through, is what it hears change.
    Reflect.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await settled();
  });
};

/** Presses the button whose text is `text`. */
const press = async (text: string): Promise<void> => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === text
  );
  if (found === undefined) {
    throw new TypeError(`No button ${text}`);
  }
  await act(async () => {
    found.click();
    await settled();
  });
};

describe("a workflow's definition, checked again", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("takes a newer revision with its text while nothing is typed, so a save builds on it", async () => {
    const drafts = fakeDrafts();
    await opened(drafts);
    // Someone else saves while the draft is unchecked; then it can be checked.
    drafts.saved.push("theirs");
    drafts.unchecked.now = false;
    await press("Check again");
    const shown = field().value;
    await type("mine again");
    await press("Check and save");

    expect({ shown, saved: drafts.saved }).toStrictEqual({
      shown: "theirs",
      saved: ["mine", "theirs", "mine again"],
    });
  });

  it("keeps typed text on the revision it was typed over, so its save meets theirs as a conflict", async () => {
    const drafts = fakeDrafts();
    await opened(drafts);
    await type("typed");
    drafts.saved.push("theirs");
    drafts.unchecked.now = false;
    await press("Check again");
    const kept = field().value;
    await press("Check and save");

    expect({
      kept,
      saved: drafts.saved,
      conflict: document.body.textContent.includes(
        "Someone changed this draft since you read it."
      ),
    }).toStrictEqual({
      kept: "typed",
      saved: ["mine", "theirs"],
      conflict: true,
    });
  });
});
