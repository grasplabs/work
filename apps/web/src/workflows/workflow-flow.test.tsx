// @vitest-environment happy-dom
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { WorkflowFlow } from "./workflow-flow.tsx";

// A workflow's Flow: the draft's checkpoint drawn from where it starts to
// where it ends, what starts it a press away; nothing to change by hand
// (Grasp's chat changes it); and, while the latest revision doesn't pass,
// the drawing it last passed with, and why.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** A step as core draws it, with nothing in it. */
const task = (id: string, index: number): DiagramTask => ({
  id,
  pointer: `/steps/${index}`,
  kind: "wait",
  label: null,
  detail: null,
  guarded: false,
  next: { kind: "continue" },
  scopes: [],
});

/** A draft at `revision` whose steps wait a minute, drawn as core would. */
const draftOf = (
  revision: number,
  ids: readonly string[],
  passes = true
): WorkflowDraft => {
  const source = JSON.stringify({
    $schema: "https://grasp.work/schemas/grasp-workflow/2.json",
    steps: ids.map((id) => ({ id, type: "wait", for: "1 minute" })),
  });
  const diagram: WorkflowDiagram = { tasks: ids.map(task) };
  return {
    revision,
    source,
    problems: passes
      ? []
      : [
          {
            code: "definition.invalid",
            message: "A step is missing its type.",
            pointer: "/steps/0",
            remedy: "Give the step a type.",
          },
        ],
    diagram: passes ? diagram : null,
  };
};

/** The Flow of `draft`, as the page holds it; what it asked the page for, in `asked`. */
const shown = async (draft: WorkflowDraft): Promise<unknown[]> => {
  const asked: unknown[] = [];
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <WorkflowFlow
          draft={draft}
          onTriggers={() => {
            asked.push("triggers");
          }}
        />
      </I18nProvider>
    );
    await settled();
  });
  return asked;
};

/** The tasks drawn on the canvas, in order. */
const drawn = (): string[] =>
  [...document.querySelectorAll("[data-ground] li[aria-label]")].map(
    (each) => each.getAttribute("aria-label") ?? ""
  );

/** The button labelled `label`, if there is one. */
const button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === label ||
      each.textContent.trim() === label
  );

const press = async (label: string): Promise<void> => {
  await act(async () => {
    button(label)?.click();
    await settled();
  });
};

describe("a workflow's Flow", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("draws the draft from where it starts to where it ends, with no step to change by hand, and shows what starts it on a press", async () => {
    const asked = await shown(draftOf(2, ["greet", "finished"]));
    const ground = document.querySelector("[data-ground]")?.textContent;
    await press("See what starts it");

    expect({
      drawn: drawn(),
      starts: ground?.startsWith("Starts"),
      ends: ground?.endsWith("Done"),
      fields: document.querySelectorAll("textarea, input").length,
      asked,
    }).toStrictEqual({
      drawn: ["greet", "finished"],
      starts: true,
      ends: true,
      fields: 0,
      asked: ["triggers"],
    });
  });

  it("says why nothing is drawn while the draft doesn't pass", async () => {
    await shown(draftOf(2, ["greet"], false));

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft doesn't pass yet: ask Grasp in the chat to fix it."
      ),
    }).toStrictEqual({ drawn: [], said: true });
  });
});
