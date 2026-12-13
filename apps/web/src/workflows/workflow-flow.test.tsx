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
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { CoreDroppedError } from "../core-dropped-error.ts";
import { PagePanel, PageWithPanel } from "../frame/page-panel.tsx";
import { catalogOf } from "./canvas/step-app.tsx";
import type { DraftStore } from "./use-workflow-editing.ts";
import {
  documentOf,
  loadExpressionParser,
  stepIdsOf,
  stepRecordAt,
} from "./workflow-edit.ts";
import { LiveFlow, WorkflowFlow } from "./workflow-flow.tsx";

// A workflow's Flow: its builders' draft drawn on its canvas under what
// starts it (by hand, with no trigger), a step opened from its card in a
// panel docked beside it, its fields to change, a change saved as the
// draft's next revision over the one it was made from; a step added from
// the picker where a `+` was pressed; a change the draft moved under
// kept, with why; nothing changed while Grasp's chat changes the draft.
// Escape in the panel or on its step closes it and gives focus back to
// its card, and anywhere else is left alone. Nothing drawn while the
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

const branch = (revision: number, ids: string[]): WorkflowDraft => {
  const draft = draftOf(revision, ids);
  const route: DiagramTask = {
    ...task("route", 0),
    kind: "forEach",
    detail: null,
    scopes: [
      {
        kind: "each",
        name: "item",
        guarded: false,
        tasks: ids.map((id, index) => ({
          ...task(id, index),
          pointer: `/steps/0/do/${index}`,
        })),
      },
    ],
  };
  const document = documentOf(draft.source);
  return {
    ...draft,
    source: JSON.stringify({
      ...document,
      steps: [
        {
          id: "route",
          type: "forEach",
          items: { $expr: "[1]" },
          do: document.steps,
        },
      ],
    }),
    diagram: { tasks: [route] },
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

/**
 * A draft kept as core keeps it, from `start`: each edit saved as the
 * next revision over the one it names, or refused with `refusal`.
 */
const storeOf = (start: WorkflowDraft, refusal?: { code: string } | Error) => {
  const saved: { revision: number; source: string }[] = [];
  let at = start;
  const store: DraftStore = {
    edit: async (input) => {
      saved.push(input);
      if (input.revision !== at.revision) {
        throw Object.assign(new Error("Moved"), { code: "draft.conflict" });
      }
      if (refusal instanceof Error) {
        throw refusal;
      }
      if (refusal !== undefined) {
        throw Object.assign(new Error("Refused"), refusal);
      }
      at = { ...at, revision: input.revision + 1, source: input.source };
      return await Promise.resolve(at);
    },
    read: async () => await Promise.resolve(at),
  };
  return { saved, store };
};

/** Types `text` into the field named `name`, as typing lands. */
const typeInto = async (name: string, text: string): Promise<void> => {
  const field = document.querySelector<HTMLInputElement>(
    `input[aria-label='${name}']`
  );
  await act$(() => {
    if (field === null) {
      return;
    }
    field.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Presses the button named `name`. */
const pressNamed = async (name: string): Promise<void> => {
  await act$(() => {
    document
      .querySelector<HTMLButtonElement>(`button[aria-label='${name}']`)
      ?.click();
  });
};

/** Picks `words` in the open picker of what to add. */
const pick = async (words: string): Promise<void> => {
  await act$(() => {
    [...document.querySelectorAll<HTMLElement>("[role='option']")]
      .find((option) => option.textContent.startsWith(words))
      ?.click();
  });
};

/** The open step's panel, as its words read. */
const panel = (): string | undefined =>
  document.querySelector("[aria-label='Step']")?.textContent ?? undefined;

/** The open step's panel's rows that open, each as its button reads and whether it is open. */
const rows = (): [string, string | null][] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[aria-label='Step'] [data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
    ),
  ].map((each) => [each.textContent, each.getAttribute("aria-expanded")]);

/** The button of the open step's panel's row named `name`. */
const row = (name: string): HTMLElement | undefined =>
  [
    ...document.querySelectorAll<HTMLElement>(
      "[aria-label='Step'] [data-slot='panel-row'] button[aria-expanded]:not([aria-haspopup])"
    ),
  ].find((each) => each.textContent.startsWith(name));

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
      store={storeOf(draftOf(2, ["greet", "finished"])).store}
      trigger={null}
    />
  );
  await act$(() => {
    card("Greet")?.focus();
    card("Greet")?.click();
  });
};

describe("a workflow's Flow", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws the draft under what starts it, opens a step in its panel with its fields to change, saves a new title on Enter as the draft's next revision, and closes it with Escape back to its card", async () => {
    const draft = draftOf(2, ["greet", "finished"]);
    const { saved, store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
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
    const closedRows = rows();
    const essentials = document.querySelector(
      "[aria-label='Step'] form"
    )?.textContent;
    const count = document.querySelector<HTMLInputElement>(
      "input[aria-label='How many']"
    )?.value;
    await act$(() => {
      document
        .querySelector<HTMLElement>("[aria-label='Step'] h2 button")
        ?.click();
    });
    await typeInto("Title", "Say hello");
    await act$(() => {
      document
        .querySelector("input[aria-label='Title']")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
    });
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
      opened: [opened?.includes("Read only"), opened?.includes("Greet")],
      rows: closedRows,
      essentials: essentials?.includes("Waits for"),
      count,
      saved: saved.map(({ revision, source }) => [
        revision,
        stepRecordAt(source, "/steps/0"),
      ]),
      closed: panel(),
      focused: document.activeElement === card("Greet"),
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      starts: true,
      opened: [false, true],
      rows: [
        ["When it runsAlways", "false"],
        ["Advancedgreet", "false"],
      ],
      essentials: true,
      count: "1",
      saved: [
        [2, { id: "greet", type: "wait", for: "1 minute", title: "Say hello" }],
      ],
      closed: undefined,
      focused: true,
    });
  });

  it("adds the step picked where a `+` was pressed, as the draft's next revision", async () => {
    const draft = draftOf(4, ["greet", "finished"]);
    const { saved, store } = storeOf(draft);
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Finished");
    await pick("Wait");

    expect(
      saved.map(({ revision, source }) => [
        revision,
        [...stepIdsOf(documentOf(source))],
      ])
    ).toStrictEqual([[4, ["greet", "finished", "wait"]]]);
  });

  it("keeps a change the draft moved under, says so, and makes it again on the draft as it now is", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draftOf(5, ["first", "greet"]));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const said = document.body.textContent.includes(
      "The draft changed meanwhile"
    );
    await act$(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Try again")
        ?.click();
    });

    expect(said).toBeTruthy();
    expect(
      saved.map(({ revision, source }) => [
        revision,
        [...stepIdsOf(documentOf(source))],
      ])
    ).toStrictEqual([
      [4, ["greet", "wait"]],
      [5, ["first", "greet", "wait"]],
    ]);
  });

  it("shows a branch's new children and asks for a fresh edit when a delete conflicts", async () => {
    const { saved, store } = storeOf(branch(5, ["greet", "later"]));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={branch(4, ["greet"])}
        store={store}
        trigger={null}
      />
    );
    await act$(() => {
      document
        .querySelector('[aria-label="More for Route"]')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
        );
    });
    await act$(() => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "Delete")
        ?.click();
    });
    expect(saved.map(({ source }) => documentOf(source).steps)).toStrictEqual([
      [],
    ]);
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Try again")
        ?.click();
    });
    expect(saved).toHaveLength(1);
    expect(document.body.textContent).toContain(
      "Refresh to review the latest draft"
    );
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Refresh")
        ?.click();
    });
    expect(document.body.textContent).not.toContain(
      "The draft changed meanwhile"
    );
    expect(drawn()).toStrictEqual(["Route", "Greet", "Later"]);
  });

  it("offers no Try again for a change whose connection dropped, as it may have gone through", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft, new CoreDroppedError(undefined));
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const buttons = new Set(
      [...document.querySelectorAll<HTMLButtonElement>("button")].map(
        ({ textContent }) => textContent
      )
    );

    expect({
      said: document.body.textContent.includes("It may have gone through"),
      tryAgain: buttons.has("Try again"),
      refresh: buttons.has("Refresh"),
      tries: saved.length,
    }).toStrictEqual({ said: true, tryAgain: false, refresh: true, tries: 1 });
  });

  it("undoes with its shortcut on the canvas, and not while another view of the page shows", async () => {
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft);
    const flow = (away: boolean) => (
      <I18nProvider i18n={i18n}>
        <WorkflowFlow
          away={away}
          catalog={new Map()}
          draft={draft}
          store={store}
          trigger={null}
        />
      </I18nProvider>
    );
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const undo = async (): Promise<void> => {
      await act$(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", metaKey: true })
        );
      });
    };
    await act$(() => {
      root?.render(flow(true));
    });
    await undo();
    const away = saved.length;
    await act$(() => {
      root?.render(flow(false));
    });
    await undo();

    expect({ away, back: saved.length }).toStrictEqual({ away: 1, back: 2 });
  });

  it("undoes nothing while a panel takes the card in the canvas's place, focus on nothing, and undoes again once it closes", async () => {
    // A chat docked beside the page on a laptop's window: the card 766px across.
    vi.stubGlobal("innerWidth", 1440);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 766, height: 800 })
    );
    const draft = draftOf(4, ["greet"]);
    const { saved, store } = storeOf(draft);
    const page = (runs: boolean) => (
      <PageWithPanel>
        <WorkflowFlow
          catalog={new Map()}
          draft={draft}
          store={store}
          trigger={null}
        />
        <PagePanel byRequest label="Runs" open={runs}>
          <aside aria-label="Runs">
            <button type="button">All runs</button>
          </aside>
        </PagePanel>
      </PageWithPanel>
    );
    await shown(page(false));
    await pressNamed("Add a step after Greet");
    await pick("Wait");
    const steps = drawn();
    const undo = async (): Promise<void> => {
      await act$(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "z", metaKey: true })
        );
      });
    };
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{page(true)}</I18nProvider>);
    });
    const inCard =
      document.querySelector("[data-slot='app-shell-page-in-card']") !== null;
    await undo();
    const away = { saved: saved.length, steps: drawn() };
    await act$(() => {
      root?.render(<I18nProvider i18n={i18n}>{page(false)}</I18nProvider>);
    });
    await undo();

    expect({ inCard, away, back: saved.length }).toStrictEqual({
      inCard: true,
      away: { saved: 1, steps },
      back: 2,
    });
  });

  it("changes nothing while Grasp's chat changes the draft, and says so", async () => {
    const draft = draftOf(4, ["greet"]);
    await shown(
      <WorkflowFlow
        busy
        catalog={new Map()}
        draft={draft}
        store={storeOf(draft).store}
        trigger={null}
      />
    );

    expect({
      said: document.body.textContent.includes("Grasp is updating the draft…"),
      add: document.querySelector<HTMLButtonElement>(
        "button[aria-label='Add a step after Greet']"
      )?.disabled,
    }).toStrictEqual({ said: true, add: true });
  });

  describe("Escape, with a step's panel open", () => {
    it("pressed in the panel closes it and gives focus back to its step", async () => {
      await greetOpened();
      await act$(() => {
        row("Advanced")?.focus();
      });
      const from = document.activeElement === row("Advanced");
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
    const draft = draftOf(2, ["greet"]);
    const { store } = storeOf(draft);
    const invalid = {
      ...draftOf(3, ["greet", "later"], false),
      source: JSON.stringify({
        ...documentOf(draft.source),
        returns: { kind: "__proto__" },
        steps: [{ id: "greet", type: "constructor" }],
      }),
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draft}
        store={store}
        trigger={null}
      />
    );
    await act$(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <WorkflowFlow
            catalog={new Map()}
            draft={invalid}
            store={store}
            trigger={null}
          />
        </I18nProvider>
      );
    });

    await act$(() => {
      card("Greet")?.click();
    });
    expect(panel()).toContain("Read only");
    expect(panel()).toContain("What it does1 minute");
    expect(document.body.textContent).toContain("Gives back a result");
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

  it("draws its builders the live version while the draft has never passed, and says so", async () => {
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={draftOf(2, ["greet", "later"], false)}
        live={{ version: 1, diagram: { tasks: [task("greet", 0)] } }}
        trigger={null}
      />
    );

    expect({
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft doesn't pass yet: ask Grasp in the chat to fix it. Its live version shows meanwhile."
      ),
    }).toStrictEqual({ drawn: ["Greet"], said: true });
  });

  it("says a draft whose check couldn't run wasn't checked, and draws it once a check again passes", async () => {
    const passing = draftOf(2, ["greet", "later"]);
    const unchecked: WorkflowDraft = {
      ...passing,
      diagram: null,
      problems: [
        {
          code: "definition.unchecked",
          message:
            "Saved, but not checked yet: the check couldn't run just now.",
          pointer: "",
          remedy: "Read the draft again in a moment to check it.",
        },
      ],
    };
    await shown(
      <WorkflowFlow
        catalog={new Map()}
        draft={unchecked}
        live={{ version: 1, diagram: { tasks: [task("greet", 0)] } }}
        store={storeOf(passing).store}
        trigger={null}
      />
    );
    const before = {
      drawn: drawn(),
      said: document.body.textContent.includes(
        "The draft couldn't be checked just now. Its live version shows meanwhile."
      ),
      blamed: document.body.textContent.includes("ask Grasp in the chat"),
    };
    await act$(() => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent === "Check again")
        ?.click();
    });

    expect({
      before,
      after: {
        drawn: drawn(),
        said: document.body.textContent.includes("couldn't be checked"),
      },
    }).toStrictEqual({
      before: { drawn: ["Greet"], said: true, blamed: false },
      after: { drawn: ["Greet", "Later"], said: false },
    });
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
      fields: document.querySelectorAll(
        "[aria-label='Step'] input, [aria-label='Step'] textarea, [aria-label='Step'] select"
      ).length,
      rows: rows().length,
    }).toStrictEqual({
      drawn: ["Greet", "Finished"],
      opened: true,
      fields: 0,
      rows: 0,
    });
  });

  it("heads a step's panel with the app it acts in: its mark and its name, in place of the kind", async () => {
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
    const head = document.querySelector(
      "[aria-label='Step'] h2"
    )?.previousElementSibling;

    expect({
      kind: head?.firstElementChild?.textContent,
      mark: head?.querySelector("[data-slot='brand-icon']") !== null,
      does: panel()?.includes("What it doesmail · send"),
    }).toStrictEqual({ kind: "Microsoft 365", mark: true, does: true });
  });
});
