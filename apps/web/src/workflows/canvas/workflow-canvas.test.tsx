// @vitest-environment happy-dom
import { catalogLogoUrl } from "@grasp-os/shared/connect";
import type { CatalogEntry, CatalogSource } from "@grasp-os/shared/connect";
import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, Profiler } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { logoOf } from "../../connections/saved-logos.ts";
import { layoutOf } from "./canvas-layout.ts";
import { catalogOf } from "./step-app.tsx";
import { WorkflowCanvas } from "./workflow-canvas.tsx";

// A workflow's canvas, as a person moves round it: what it does with the
// UI SDK's viewport and roving focus (`createViewport` and `spatialMove`
// are marked experimental there), pinned here so an update of the SDK
// that changes them fails: the arrow keys go to the nearest step that way;
// a pointer's press on a step opens it and moves nothing, while one on the
// empty ground drags the view; the zoom keys zoom, the zoom buttons step
// by 10%; the wheel pans; Fit shows as much as reads, never below 40%; a
// step that stops the run is said to end it; and a pan or a zoom of a
// workflow of 200 steps renders none of them again. (Enter on a step, a
// browser's own press of a button, is the end-to-end journey's,
// e2e/workflow-canvas.e2e.ts: this DOM has no keyboard activation.)
//
// The DOM here lays nothing out, so the frame is given the size a page
// would give it, where Fit needs one.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A step as core draws it. */
const step = (
  id: string,
  kind = "wait",
  scopes: DiagramScope[] = []
): DiagramTask => ({
  id,
  pointer: `/steps/${id}`,
  kind,
  label: id,
  detail: null,
  guarded: false,
  app: null,
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, tasks });

/** `route` decides between `ada` and `other`, then `finished`. */
const routing: WorkflowDiagram = {
  tasks: [
    step("route", "if", [
      scope("then", [step("ada")]),
      scope("else", [step("other")]),
    ]),
    step("finished"),
  ],
};

/**
 * The canvas of `diagram`, its steps' apps named by `catalog`; what it was
 * asked to open; how often it rendered; and `redraw`, the canvas again as
 * the draft changes or another step opens.
 */
const drawn = async (
  diagram: WorkflowDiagram,
  catalog: readonly CatalogEntry[] = [],
  adding: Pick<ComponentProps<typeof WorkflowCanvas>, "editing"> = {}
) => {
  const opened: string[] = [];
  const renders = { count: 0 };
  const host = document.createElement("div");
  document.body.append(host);
  const shown = createRoot(host);
  root = shown;
  const draw = (now: WorkflowDiagram, chosen: string | null) => {
    shown.render(
      <I18nProvider i18n={i18n}>
        <Profiler
          id="canvas"
          onRender={() => {
            renders.count += 1;
          }}
        >
          <WorkflowCanvas
            catalog={catalogOf(catalog)}
            chosen={chosen}
            diagram={now}
            label="Diagram"
            onStep={(task) => {
              opened.push(task.id);
            }}
            {...adding}
          />
        </Profiler>
      </I18nProvider>
    );
  };
  await act(async () => {
    draw(diagram, null);
    await Promise.resolve();
  });
  const redraw = async (now: WorkflowDiagram, chosen: string | null) => {
    await act(async () => {
      draw(now, chosen);
      await Promise.resolve();
    });
  };
  return { opened, renders, redraw };
};

const frame = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-slot='workflow-canvas']"
  );
  if (found === null) {
    throw new Error("No canvas drawn");
  }
  return found;
};

/**
 * Where the world stands and its scale, from its transform: the
 * viewport's, offset by where the pane that finds things rests (the same
 * on every read, so a move reads as a change between two reads).
 */
const view = (): { x: number; y: number; zoom: number } => {
  const transform =
    document
      .querySelector<HTMLElement>("[data-slot='workflow-canvas-world']")
      ?.style.getPropertyValue("transform") ?? "";
  const read =
    /translate\((?<x>-?[\d.]+)px, ?(?<y>-?[\d.]+)px\) scale\((?<zoom>[\d.]+)\)/u.exec(
      transform
    )?.groups ?? {};
  return { x: Number(read.x), y: Number(read.y), zoom: Number(read.zoom) };
};

/** How far the world moved since `from`, and its scale now. */
const movedFrom = (from: { x: number; y: number }) => {
  const now = view();
  return { dx: now.x - from.x, dy: now.y - from.y, zoom: now.zoom };
};

/** Gives the frame the size a page would, `width` by `height`. */
const sized = (width: number, height: number): void => {
  Object.defineProperty(frame(), "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
    }),
  });
};

/** Where step `id` of `diagram` stands in the frame now, top and bottom. */
const onScreen = (diagram: WorkflowDiagram, id: string) => {
  const placed = layoutOf(diagram).cards.find((each) => each.task.id === id);
  const { y, zoom } = view();
  // The world's transform counts in how far its pane rests scrolled.
  const rest =
    document.querySelector("[data-slot='workflow-canvas-pane']")?.scrollTop ??
    0;
  const top = (placed?.y ?? Number.NaN) * zoom + y - rest;
  return { top, bottom: top + (placed?.height ?? 0) * zoom };
};

/** The card of step `id`. */
const card = (id: string): HTMLButtonElement => {
  const found = document.querySelector<HTMLButtonElement>(
    `li[aria-label="${id}"] > [data-slot='workflow-canvas-step']`
  );
  if (found === null) {
    throw new Error(`No card for ${id}`);
  }
  return found;
};

const key = async (target: HTMLElement, name: string): Promise<void> => {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true })
    );
    await Promise.resolve();
  });
};

/** Presses the button named `name`, as a click. */
const press = async (name: string): Promise<void> => {
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>(`button[aria-label='${name}']`)
      ?.click();
    await Promise.resolve();
  });
};

/** A pointer's `type` event at `x`, `y` on `target`. */
const pointer = (
  target: Element,
  type: string,
  x: number,
  y: number,
  pointerType: "mouse" | "touch" = "mouse"
): PointerEvent => {
  const event = new PointerEvent(type, {
    pointerId: 1,
    button: 0,
    pointerType,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
};

/**
 * Presses `item` with a pointer as a browser sends it (pointerdown on the
 * inner label span, pointer movement, pointerup, then click). Happy-dom does
 * not emulate browser pointer-capture retargeting of `pointerup`/`click`, so
 * moving the pointer between down and up proves whether the canvas started a
 * pan (real pointer capture is verified in e2e/workflow-canvas.e2e.ts).
 */
const pointerClick = async (item: HTMLElement): Promise<void> => {
  await act(async () => {
    const hit = item.firstElementChild ?? item;
    pointer(hit, "pointerdown", 10, 10);
    pointer(hit, "pointermove", 40, 40);
    pointer(hit, "pointerup", 40, 40);
    item.click();
    await Promise.resolve();
  });
};

/** The names of the buttons that add a step or a way, in the order of the page. */
const addButtons = () =>
  [...document.querySelectorAll("button[aria-label^='Add ']")].map((button) =>
    button.getAttribute("aria-label")
  );

/** The zoom's figure between the zoom buttons. */
const figure = (): string =>
  document.querySelector("[data-slot='workflow-canvas-zoom']")?.textContent ??
  "";

const focused = (): string | null | undefined =>
  document.activeElement?.closest("li")?.getAttribute("aria-label");

/** What a step's card says about where the run goes after it, read from its description. */
const said = (id: string): string | undefined => {
  const words = card(id).getAttribute("aria-describedby");
  return words === null
    ? undefined
    : (document.querySelector(`#${words}`)?.textContent ?? undefined);
};

/** A catalog entry, with the logo core serves for it, if any. */
const entry = (
  source: CatalogSource,
  id: string,
  name: string,
  logo: string | null
): CatalogEntry => ({
  source,
  id,
  name,
  categories: [],
  toolCount: null,
  logo,
  group: "Other",
  auth: "managed",
});

/** A step that calls `app` through a connection, as core draws it. */
const calling = (id: string, app: DiagramTask["app"]): DiagramTask => ({
  ...step(id, "call"),
  detail: `${id} · send`,
  app,
});

/** What the mark on step `id`'s card shows: its kind's icon, a mark, or an image, and the image's state. */
const markOf = (id: string) => {
  const image = card(id).querySelector("img");
  return {
    image: image?.getAttribute("src") ?? null,
    imageShown: image !== null && image.getAttribute("aria-hidden") === null,
    brandMark: card(id).querySelector("[data-slot='brand-icon']") !== null,
    // An icon of the product's, not inside an app's mark.
    kindIcon: [...card(id).querySelectorAll("svg")].some(
      (icon) => icon.closest("[data-slot='brand-icon']") === null
    ),
  };
};

describe("a workflow's canvas", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("goes from step to step with the arrow keys in the direction pressed, one tab stop for them all, and opens the step pressed", async () => {
    const { opened } = await drawn(routing);
    const stops = [
      ...document.querySelectorAll("[data-slot='workflow-canvas-step']"),
    ].filter((each) => each.getAttribute("tabindex") === "0").length;
    await act(async () => {
      card("ada").focus();
      await Promise.resolve();
    });
    const moves: (string | null | undefined)[] = [];
    for (const arrow of ["ArrowRight", "ArrowDown", "ArrowUp", "ArrowLeft"]) {
      const at = document.activeElement;
      if (at instanceof HTMLElement) {
        // oxlint-disable-next-line no-await-in-loop -- one key after another
        await key(at, arrow);
      }
      moves.push(focused());
    }
    await act(async () => {
      card("other").click();
      await Promise.resolve();
    });

    expect({ stops, moves, opened }).toStrictEqual({
      stops: 1,
      // To its right, the step its ways go on to; down, to the other
      // way; back up to it; and left, to the step its ways leave from.
      moves: ["finished", "other", "ada", "route"],
      opened: ["other"],
    });
  });

  it("zooms with + and -, back to full size with 0, and pans with the wheel and a drag on the empty ground", async () => {
    await drawn(routing);
    const start = view();
    const seen: ReturnType<typeof movedFrom>[] = [movedFrom(start)];
    for (const zoomKey of ["+", "0", "-"]) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another
      await key(card("route"), zoomKey);
      seen.push(movedFrom(start));
    }
    await key(card("route"), "0");
    await act(async () => {
      frame().dispatchEvent(
        new WheelEvent("wheel", { deltaX: 30, deltaY: 40, bubbles: true })
      );
      await Promise.resolve();
    });
    seen.push(movedFrom(start));
    await act(async () => {
      const ground = frame();
      ground.dispatchEvent(
        new PointerEvent("pointerdown", {
          pointerId: 1,
          button: 0,
          pointerType: "mouse",
          clientX: 100,
          clientY: 100,
          bubbles: true,
        })
      );
      ground.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: 1,
          pointerType: "mouse",
          clientX: 160,
          clientY: 120,
          bubbles: true,
        })
      );
      ground.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerId: 1,
          pointerType: "mouse",
          bubbles: true,
        })
      );
      await Promise.resolve();
    });
    seen.push(movedFrom(start));

    // The zoom keys zoom about the frame's middle, which a frame this DOM
    // gives no size has at its corner: the world stays where it is.
    expect(seen).toStrictEqual([
      { dx: 0, dy: 0, zoom: 1 },
      { dx: 0, dy: 0, zoom: 1.25 },
      { dx: 0, dy: 0, zoom: 1 },
      { dx: 0, dy: 0, zoom: 0.8 },
      // The wheel pans against its scroll; then a drag pans with the pointer.
      { dx: -30, dy: -40, zoom: 1 },
      { dx: 30, dy: -20, zoom: 1 },
    ]);
  });

  it("fits the whole drawing in the frame, never larger than full size", async () => {
    await drawn(routing);
    const box = { left: 0, top: 0, width: 400, height: 300 };
    Object.defineProperty(frame(), "getBoundingClientRect", {
      value: () => ({ ...box, right: box.width, bottom: box.height }),
    });
    await press("Fit to the screen");
    const small = view().zoom;
    box.width = 2200;
    box.height = 1200;
    await press("Fit to the screen");
    const large = view().zoom;

    // In 400 by 300 pixels the drawing would read at under 40%: it stays
    // at 40%, from its top. In 2200 by 1200 its stages and its End fit
    // whole, in steps of 5%, never above full size.
    expect({ small, large }).toStrictEqual({ small: 0.4, large: 1 });
  });

  it("opens a step on a pointer's press and moves nothing, drags the view from the empty ground, and steps the zoom by 10% from its buttons", async () => {
    const { opened } = await drawn(routing);
    const start = view();
    await act(async () => {
      const ada = card("ada");
      pointer(ada, "pointerdown", 10, 10);
      pointer(ada, "pointermove", 40, 40);
      pointer(ada, "pointerup", 40, 40);
      ada.click();
      await Promise.resolve();
    });
    const afterCard = movedFrom(start);
    await act(async () => {
      pointer(frame(), "pointerdown", 10, 10);
      pointer(frame(), "pointermove", 40, 50);
      pointer(frame(), "pointerup", 40, 50);
      await Promise.resolve();
    });
    const afterGround = movedFrom(start);
    await act(async () => {
      pointer(frame(), "pointerdown", 10, 10, "touch");
      pointer(frame(), "pointermove", 25, 30, "touch");
      pointer(frame(), "pointerup", 25, 30, "touch");
      await Promise.resolve();
    });
    const afterTouch = movedFrom(start);
    await press("Zoom in");
    await press("Zoom in");
    const zoomedIn = view().zoom;
    await press("Zoom out");

    expect({
      opened,
      afterCard,
      afterGround,
      afterTouch,
      zoomedIn,
      zoomedOut: view().zoom,
    }).toStrictEqual({
      opened: ["ada"],
      afterCard: { dx: 0, dy: 0, zoom: 1 },
      afterGround: { dx: 30, dy: 40, zoom: 1 },
      afterTouch: { dx: 45, dy: 60, zoom: 1 },
      zoomedIn: 1.2,
      zoomedOut: 1.1,
    });
  });

  it("pans empty ground even when the workflow has no steps and the frame itself takes focus", async () => {
    await drawn({ tasks: [] });
    const start = view();
    await act(async () => {
      pointer(frame(), "pointerdown", 10, 10);
      pointer(frame(), "pointermove", 35, 25);
      pointer(frame(), "pointerup", 35, 25);
      await Promise.resolve();
    });

    expect({
      tabIndex: frame().getAttribute("tabindex"),
      moved: movedFrom(start),
    }).toStrictEqual({
      tabIndex: "0",
      moved: { dx: 25, dy: 15, zoom: 1 },
    });
  });

  it("keeps the open step in view as Grasp adds steps above it, and puts focus on the first step left once Grasp takes the open one out", async () => {
    const before = { tasks: ["a", "b", "c", "d"].map((id) => step(id)) };
    const { redraw } = await drawn(before);
    sized(400, 300);
    await redraw(before, "c");
    // Grasp writes eight steps in before the open one.
    const grown = {
      tasks: [
        ...["a", "b"].map((id) => step(id)),
        ...["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"].map((id) =>
          step(id)
        ),
        ...["c", "d"].map((id) => step(id)),
      ],
    };
    await redraw(grown, "c");
    const open = onScreen(grown, "c");
    // Then takes the open step out: its panel closes.
    await redraw(
      { tasks: grown.tasks.filter((each) => each.id !== "c") },
      null
    );

    expect({
      inView: open.top >= 0 && open.bottom <= 300,
      focus: focused(),
    }).toStrictEqual({ inView: true, focus: "a" });
  });

  it("leaves focus where the person types, outside the canvas, as Grasp takes the open step out", async () => {
    const before = { tasks: ["a", "b", "c"].map((id) => step(id)) };
    const { redraw } = await drawn(before);
    await redraw(before, "b");
    // The chat beside the canvas, its composer focused.
    const composer = document.createElement("textarea");
    document.body.append(composer);
    composer.focus();
    await redraw(
      { tasks: before.tasks.filter((each) => each.id !== "b") },
      null
    );

    expect(document.activeElement).toBe(composer);
  });

  it("says a step that stops the run ends the workflow, one that stops only if its condition holds where the run goes on, and the others where they go on", async () => {
    await drawn({
      tasks: [
        step("check", "if", [
          scope("then", [step("stop", "raise")]),
          scope("else", [{ ...step("maybe", "raise"), guarded: true }]),
        ]),
        step("file"),
      ],
    });
    expect({
      stop: said("stop"),
      maybe: said("maybe"),
      check: said("check"),
    }).toStrictEqual({
      stop: "Ends the run and says why",
      maybe:
        "Ends the run and says why. Only if its condition holds. Then file",
      check: "Goes one way or the other on a rule. Then file",
    });
  });

  it("offers its builders to add, duplicate and delete steps from the canvas without panning the view", async () => {
    const shape: WorkflowDiagram = {
      tasks: [
        step("route", "if", [scope("then", [step("ada")]), scope("else", [])]),
        step("finished"),
      ],
    };
    await drawn(shape);
    const reading = addButtons();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const added: unknown[] = [];
    const duplicated: string[] = [];
    const deleted: string[] = [];
    await drawn(shape, [], {
      editing: {
        locked: false,
        members: [],
        lackOf: () => null,
        onInsert: (at, choice) => {
          added.push([at, choice.kind]);
        },
        onDuplicate: (task) => {
          duplicated.push(task.id);
        },
        onDelete: (task) => {
          deleted.push(task.id);
        },
      },
    });
    const editing = addButtons();
    const start = view();
    await press("Add a step to No");
    const waitOption = [
      ...document.querySelectorAll<HTMLElement>("[role='option']"),
    ].find((option) => option.textContent.startsWith("Wait"));
    if (waitOption === undefined) {
      throw new Error("No Wait option in picker");
    }
    await act(async () => {
      waitOption.dispatchEvent(
        new WheelEvent("wheel", { deltaX: 0, deltaY: 40, bubbles: true })
      );
      await Promise.resolve();
    });
    await pointerClick(waitOption);
    await press("More for ada");
    const duplicateItem = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ].find((item) => item.textContent.includes("Duplicate"));
    if (duplicateItem === undefined) {
      throw new Error("No Duplicate menu item");
    }
    await pointerClick(duplicateItem);
    await press("More for ada");
    const deleteItem = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ].find((item) => item.textContent.includes("Delete"));
    if (deleteItem === undefined) {
      throw new Error("No Delete menu item");
    }
    await pointerClick(deleteItem);
    const afterMenus = movedFrom(start);
    await act(async () => {
      pointer(frame(), "pointerdown", 10, 10);
      pointer(frame(), "pointermove", 50, 30);
      pointer(frame(), "pointerup", 50, 30);
      await Promise.resolve();
    });
    const afterGround = movedFrom(start);

    expect({
      reading,
      editing,
      added,
      duplicated,
      deleted,
      afterMenus,
      afterGround,
    }).toStrictEqual({
      reading: [],
      editing: [
        "Add a step to No",
        "Add a step after ada",
        "Add a step after finished",
        "Add a step before route",
        "Add a step before ada",
        "Add a step after ada",
        "Add a step before finished",
        "Add a step after finished",
      ],
      added: [[{ step: "/steps/route", path: "else", index: 0 }, "wait"]],
      duplicated: ["ada"],
      deleted: ["ada"],
      afterMenus: { dx: 0, dy: 0, zoom: 1 },
      afterGround: { dx: 40, dy: 20, zoom: 1 },
    });
  });

  it("pans and zooms a workflow of 200 steps without rendering a step again", async () => {
    const many: WorkflowDiagram = {
      tasks: Array.from({ length: 200 }, (_, index) =>
        step(`step${String(index)}`)
      ),
    };
    const { renders } = await drawn(many);
    const before = renders.count;
    const start = view();
    await act(async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        frame().dispatchEvent(
          new WheelEvent("wheel", { deltaX: 5, deltaY: 25, bubbles: true })
        );
      }
      await Promise.resolve();
    });
    const panned = renders.count - before;
    const atFull = figure();
    await key(card("step0"), "+");

    expect({
      steps: document.querySelectorAll("[data-slot='workflow-canvas-step']")
        .length,
      moved: movedFrom(start),
      rendersPanning: panned,
      // A zoom renders the figure between the zoom buttons, its one part
      // that reads the view: one commit, the steps not in it.
      rendersZooming: renders.count - before - panned,
      figure: [atFull, figure()],
    }).toStrictEqual({
      steps: 200,
      // Panned by the wheel, then zoomed about the frame's corner.
      moved: { dx: -125, dy: -625, zoom: 1.25 },
      rendersPanning: 0,
      rendersZooming: 1,
      figure: ["100%", "125%"],
    });
  });

  it("shows the app a step acts in by its logo and in its line, the product's own mark, else the logo the web app ships or core serves once it has loaded, else the step's kind, as for a step whose app isn't known", async () => {
    const madeFromUrl = `mcp_${"0".repeat(32)}`;
    const broken = `mcp_${"1".repeat(32)}`;
    await drawn(
      {
        tasks: [
          calling("served", {
            kind: "connection",
            source: "connector",
            id: madeFromUrl,
          }),
          calling("saved", {
            kind: "connection",
            source: "connector",
            id: "miro",
          }),
          calling("broken", {
            kind: "connection",
            source: "connector",
            id: broken,
          }),
          calling("outside", {
            kind: "connection",
            source: "connector",
            id: "asana",
          }),
          calling("own", {
            kind: "connection",
            source: "native",
            id: "microsoft",
          }),
          calling("unlisted", {
            kind: "connection",
            source: "connector",
            id: "stripe",
          }),
          calling("unknown", null),
          calling("notes", { kind: "app", title: "Notes" }),
        ],
      },
      [
        entry("connector", madeFromUrl, "Ledger", catalogLogoUrl(madeFromUrl)),
        // A built-in: the web app ships its logo, core serves none.
        entry("connector", "miro", "Miro", null),
        entry("connector", broken, "Trello", catalogLogoUrl(broken)),
        // A logo from anywhere but core's own route is never shown.
        entry("connector", "asana", "Asana", "https://logos.example/asana.png"),
        entry("native", "microsoft", "Microsoft 365", null),
      ]
    );
    const loading = markOf("served");
    const saved = card("saved").querySelector("img")?.getAttribute("src");
    await act(async () => {
      card("served").querySelector("img")?.dispatchEvent(new Event("load"));
      card("own").querySelector("img")?.dispatchEvent(new Event("load"));
      card("broken").querySelector("img")?.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });

    expect(saved).toMatch(/\/connectors\/miro\/logo\.png/u);
    expect({
      // What a screen reader hears of each card: its name, then its line.
      names: ["served", "own", "unlisted", "unknown", "notes"].map((id) =>
        card(id).textContent.trim()
      ),
      loading,
      served: markOf("served"),
      broken: markOf("broken"),
      outside: markOf("outside"),
      own: markOf("own"),
      unlisted: markOf("unlisted"),
      notes: markOf("notes"),
    }).toStrictEqual({
      names: [
        "servedDo · Ledger",
        "ownDo · Microsoft 365",
        "unlistedDo · unlisted · send",
        "unknownDo · unknown · send",
        "notesDo · Notes",
      ],
      // Until it has loaded: out of sight, the kind's icon in its place.
      loading: {
        image: `/api/catalog/logos/connector/${madeFromUrl}`,
        imageShown: false,
        brandMark: false,
        kindIcon: true,
      },
      served: {
        image: `/api/catalog/logos/connector/${madeFromUrl}`,
        imageShown: true,
        brandMark: false,
        kindIcon: false,
      },
      // One that doesn't load: never a broken image, the kind's icon.
      broken: {
        image: `/api/catalog/logos/connector/${broken}`,
        imageShown: false,
        brandMark: false,
        kindIcon: true,
      },
      outside: {
        image: null,
        imageShown: false,
        brandMark: false,
        kindIcon: true,
      },
      own: {
        image: logoOf("microsoft", null),
        imageShown: true,
        brandMark: false,
        kindIcon: false,
      },
      unlisted: {
        image: null,
        imageShown: false,
        brandMark: false,
        kindIcon: true,
      },
      notes: {
        image: null,
        imageShown: false,
        brandMark: false,
        kindIcon: true,
      },
    });
  });
});
