// @vitest-environment happy-dom
import { catalogGroupOf } from "@grasp-os/shared/connect";
import type { CatalogEntry } from "@grasp-os/shared/connect";
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowDraft,
  WorkflowPublishedDiagram,
} from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { catalogOf } from "./canvas/step-app.tsx";
import { LiveFlow, WorkflowFlow } from "./workflow-flow.tsx";

// A workflow's Flow, read only: its builders' draft drawn on its canvas
// under what starts it (by hand, with no trigger), a step opened from its
// card in a panel docked beside it, which says what it is and where it
// goes, and, a tab away, its own fields as the draft holds them; Escape in
// the panel or on its step closes it and gives focus back to its card, and
// anywhere else is left alone. Nothing drawn while the
// latest revision doesn't pass, with why. The live version someone who
// uses it sees: drawn, a step opened, with no fields, never the draft's.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every update already on its way land. */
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
  detail: "1 minute",
  guarded: false,
  app: null,
  scopes: [],
});

/** A draft at `revision` whose steps wait a minute, drawn as core would. */
const draftOf = (
  revision: number,
  ids: readonly string[],
  passes = true
): WorkflowDraft => {
  const source = JSON.stringify({
    $schema: "https://joingrasp.app/schemas/workflow.v1.json",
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

const shown = async (page: ReactNode): Promise<void> => {
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(<I18nProvider i18n={i18n}>{page}</I18nProvider>);
    await settled();
  });
};

/** The steps drawn on the canvas, in order, as a screen reader lists them. */
const drawn = (): string[] =>
  [
    ...document.querySelectorAll(
      "[data-slot='workflow-canvas'] li[aria-label]"
    ),
  ].map((each) => each.getAttribute("aria-label") ?? "");

/** The card of step `name`. */
const card = (name: string): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(
    `li[aria-label="${name}"] > [data-slot='workflow-canvas-step']`
  );

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    await settled();
  });
};

/** The open step's panel, as its words read. */
const panel = (): string | undefined =>
  document.querySelector("[aria-label='Step']")?.textContent ?? undefined;

/** The tab named `name` of the open step's panel. */
const tab = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[role='tab']")].find(
    (each) => each.textContent.trim() === name
  );

/** Escape pressed on `where`, as a key press lands; whether it was used. */
const escapeOn = async (where: Element | null): Promise<boolean> => {
  const press = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act$(() => {
    where?.dispatchEvent(press);
  });
  return press.defaultPrevented;
};

/** Opens step Greet in its panel, from its focused card. */
const greetOpened = async (): Promise<void> => {
  await shown(
    <WorkflowFlow
      catalog={new Map()}
      draft={draftOf(2, ["greet", "finished"])}
      trigger={null}
    />
  );
  await act$(() => {
    card("Greet")?.focus();
    card("Greet")?.click();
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

  it("draws the draft under what starts it, opens a step in its panel, read only, its fields a tab away, and closes it with Escape back to its card", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet", "finished"])}
        trigger={null}
      />
    );
    const starts = document.querySelector(
      "[data-slot='workflow-canvas-world']"
    )?.textContent;
    await act$(() => {
      card("Greet")?.click();
    });
    const opened = panel();
    const tabs = [...document.querySelectorAll("[role='tab']")].map(
      (each) => each.textContent
    );
    await act$(() => {
      tab("Setup")?.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 })
      );
      tab("Setup")?.click();
    });
    const setup = document.querySelector(
      "[role='tabpanel']:not([hidden])"
    )?.textContent;
    await act$(() => {
      document
        .querySelector("[aria-label='Step']")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
    });

    expect({
      drawn: drawn(),
      starts: starts?.includes("By hand or from a chat"),
      opened: [
        opened?.includes("Read only"),
        opened?.includes("What it does1 minute"),
      ],
      tabs,
      setup: setup?.includes("Waits for1 minute"),
      closed: panel(),
      focused: document.activeElement === card("Greet"),
      save: document.querySelector("textarea"),
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      starts: true,
      opened: [true, true],
      tabs: ["Overview", "Setup", "Settings"],
      setup: true,
      closed: undefined,
      focused: true,
      save: null,
    });
  });

  describe("Escape, with a step's panel open", () => {
    it("pressed in the panel closes it and gives focus back to its step", async () => {
      await greetOpened();
      await act$(() => {
        tab("Setup")?.focus();
      });
      const from = document.activeElement === tab("Setup");
      await escapeOn(document.activeElement);

      expect({
        from,
        panel: panel(),
        focused: document.activeElement === card("Greet"),
      }).toStrictEqual({ from: true, panel: undefined, focused: true });
    });

    it("pressed on the open step's card closes it, focus staying on the step", async () => {
      await greetOpened();
      await escapeOn(card("Greet"));

      expect({
        panel: panel(),
        focused: document.activeElement === card("Greet"),
      }).toStrictEqual({ panel: undefined, focused: true });
    });

    it("pressed outside the canvas stays that place's: not taken, the panel open", async () => {
      await greetOpened();
      const elsewhere = document.createElement("input");
      document.body.append(elsewhere);
      elsewhere.focus();
      const taken = await escapeOn(elsewhere);

      expect({ taken, panel: panel() !== undefined }).toStrictEqual({
        taken: false,
        panel: true,
      });
    });
  });

  it("draws nothing while the draft has never passed, and says why, with no word of an earlier drawing", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet"], false)}
        trigger={null}
      />
    );

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes("The draft doesn't pass yet"),
      earlier: document.body.textContent.includes("as they last passed"),
    }).toStrictEqual({ drawn: [], said: true, earlier: false });
  });

  it("keeps drawing the draft as it last passed once it doesn't, and says so", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet"])}
        trigger={null}
      />
    );
    await act$(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <WorkflowFlow
            catalog={new Map()}
            draft={draftOf(3, ["greet", "later"], false)}
            trigger={null}
          />
        </I18nProvider>
      );
    });

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft doesn't pass yet: ask Grasp in the chat to fix it. Its steps show as they last passed."
      ),
    }).toStrictEqual({ drawn: ["Greet"], said: true });
  });

  it("says a draft an older Grasp made starts from the live version or an empty one, though it passes", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={{ ...draftOf(0, ["greet"]), outdated: "live" }}
        trigger={null}
      />
    );
    const live = {
      drawn: drawn(),
      said: document.body.textContent.includes(
        "This draft was made by an older version of Grasp, so it now starts from the live version."
      ),
      failing: document.body.textContent.includes("The draft doesn't pass yet"),
    };
    await act$(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <WorkflowFlow
            catalog={new Map()}
            draft={{ ...draftOf(0, []), outdated: "starter" }}
            trigger={null}
          />
        </I18nProvider>
      );
    });

    expect({
      live,
      starter: document.body.textContent.includes(
        "This draft was made by an older version of Grasp, so it now starts from an empty workflow."
      ),
    }).toStrictEqual({
      live: { drawn: ["Greet"], said: true, failing: false },
      starter: true,
    });
  });

  it("says nothing of an older Grasp for a draft without the field", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet"])}
        trigger={null}
      />
    );

    expect(document.body.textContent).not.toContain("older version of Grasp");
  });

  it("draws someone who uses it the live version, and opens a step to read, with no fields", async () => {
    const live: WorkflowPublishedDiagram = {
      version: 3,
      diagram: { tasks: [task("greet", 0), task("finished", 1)] },
    };
    await shown(<LiveFlow catalog={new Map()} published={live} />);
    await act$(() => {
      card("Finished")?.click();
    });

    expect({
      drawn: drawn(),
      opened: panel()?.includes("What it does1 minute"),
      tabs: document.querySelectorAll("[role='tab']").length,
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      opened: true,
      tabs: 0,
    });
  });

  it("heads a step's panel with the app it acts in: its mark and its name beside the kind", async () => {
    const send: DiagramTask = {
      ...task("send", 0),
      kind: "call",
      detail: "mail · send",
      app: { kind: "connection", source: "native", id: "microsoft" },
    };
    const microsoft: CatalogEntry = {
      source: "native",
      id: "microsoft",
      name: "Microsoft 365",
      categories: [],
      toolCount: null,
      logo: null,
      description: null,
      group: catalogGroupOf([]),
      auth: "managed",
    };
    await shown(
      <LiveFlow
        catalog={catalogOf([microsoft])}
        published={{ version: 1, diagram: { tasks: [send] } }}
      />
    );
    await act$(() => {
      card("Send")?.click();
    });
    const head = document.querySelector("[aria-label='Step'] h2")?.parentElement
      ?.parentElement;

    expect({
      kind: head?.querySelector("h2 + div")?.textContent,
      mark: head?.querySelector("[data-slot='brand-icon']") !== null,
      does: panel()?.includes("What it doesmail · send"),
    }).toStrictEqual({ kind: "Do · Microsoft 365", mark: true, does: true });
  });
});
