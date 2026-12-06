// @vitest-environment happy-dom
import type { Goal } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { GoalsEditor } from "./goals-editor.tsx";

// The board's goals as an admin changes them on the Vision page: a new
// goal, a goal worded again, and the workflows that serve one, each sent
// to core as the brain's records (goal-records.ts), against core faked at
// the session. Only admins are offered it, and core takes it from them
// alone (apps/core/test/brain-goals.test.ts).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const goal: Goal = {
  id: "goal-close",
  versions: [
    {
      title: "Close the books in three days",
      howWeNotice: "",
      sourceId: "src-board",
      date: "2026-10-01",
    },
  ],
  workflows: [],
};

const tally: WorkflowSummary = {
  workflowId: workflowResourceIdSchema.parse("tally"),
  name: "tally",
  title: "Month-end tally",
  version: 1,
  owner: { userId: "me", name: "Ada" },
  lastRun: null,
  waiting: 0,
  failed: 0,
  handled: 0,
};

/** The editor on `goal`: each batch of records core was sent. */
const shown = async (): Promise<BrainRecordInput[][]> => {
  const sent: BrainRecordInput[][] = [];
  const session = {
    brain: {
      addRecords: async (records: BrainRecordInput[]) => {
        sent.push(records);
        await Promise.resolve();
      },
    },
    workflows: { overview: async () => await Promise.resolve([tally]) },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <GoalsEditor goals={[goal]} />,
    }),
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
  return sent;
};

/** Presses the button named, or saying, `name`, in `within`. */
const press = async (name: string, within: ParentNode = document) => {
  await act(async () => {
    [...within.querySelectorAll("button")]
      .find(
        (each) =>
          each.getAttribute("aria-label") === name ||
          each.textContent.trim().startsWith(name)
      )
      ?.click();
    await Promise.resolve();
  });
};

/** The open dialog. */
const dialog = (): Element => {
  const found = document.querySelector('[role="dialog"]');
  if (found === null) {
    throw new TypeError("No dialog open");
  }
  return found;
};

/** Types `value` into the open dialog's field labelled `label`. */
const fill = async (label: string, value: string): Promise<void> => {
  const named = [...dialog().querySelectorAll("label")].find(
    (each) => each.textContent.trim() === label
  );
  const field = document.querySelector(`[id="${named?.htmlFor ?? ""}"]`);
  if (
    !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
  ) {
    throw new TypeError(`No ${label} field`);
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** What each record sent says, without the IDs a record is given. */
const said = (records: BrainRecordInput[]) =>
  records.map((record) => {
    if (record.type === "goal" || record.type === "goalVersion") {
      return [record.type, record.title, record.howWeNotice];
    }
    if (record.type === "goalLink") {
      return [record.type, record.goalId, record.workflow, record.linked];
    }
    return [record.type, record.id];
  });

describe("the board's goals, as an admin changes them", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("adds a goal, words one again and links a workflow that serves it, each sent to core as the brain's records of the day", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-27T10:00:00Z"),
      toFake: ["Date"],
    });
    const sent = await shown();

    await press("Add a goal");
    await fill("Goal", "Answer within a day");
    await fill("How we notice it", "Nobody waits.");
    await press("Save", dialog());
    await press(`Reword ${goal.versions[0]?.title ?? ""}`);
    await fill("Goal", "Close the books in two days");
    await press("Save", dialog());
    await press(`Workflows of ${goal.versions[0]?.title ?? ""}`);
    await act(async () => {
      dialog().querySelector<HTMLElement>('[role="checkbox"]')?.click();
      await Promise.resolve();
    });
    await press("Save", dialog());

    expect(sent.map(said)).toStrictEqual([
      [
        ["source", "src-goals-2026-11-27"],
        ["goal", "Answer within a day", "Nobody waits."],
      ],
      [
        ["source", "src-goals-2026-11-27"],
        ["goalVersion", "Close the books in two days", ""],
      ],
      [["goalLink", goal.id, "tally", true]],
    ]);
  });
});
