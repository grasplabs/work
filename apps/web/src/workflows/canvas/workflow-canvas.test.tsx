// @vitest-environment happy-dom
import { catalogLogoUrl } from "@grasp-os/shared/connector-catalog";
import type {
  CatalogEntry,
  CatalogSource,
} from "@grasp-os/shared/connector-catalog";
import type {
  DiagramScope,
  DiagramTask,
  TraceStep,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { nothing } from "@grasp-os/ui/lib/utils";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, Profiler, useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { logoOf } from "../../connections/saved-logos.ts";
import { messages as dutch } from "../../locales/nl/messages.po";
import { wordsOf } from "../../testing/test-words.ts";
import { firstPathOf } from "../choice-paths.ts";
import { layoutOf, END_ID, START_ID } from "./canvas-layout.ts";
import { useUnderFlow } from "./panel-place.ts";
import { catalogOf } from "./step-app.tsx";
import { WorkflowCanvas } from "./workflow-canvas.tsx";

// A workflow's canvas, as a person moves round it: what it does with the
// UI SDK's viewport and roving focus (`createViewport` and `spatialMove`
// are marked experimental there), pinned here so an update of the SDK
// that changes them fails: the arrow keys go to the nearest step that way;
// a pointer's press on a step opens it and moves nothing, while one on the
// empty ground drags the view; the zoom keys zoom, the zoom buttons step
// by 10%; the wheel pans; Fit shows all of it, never below 20%; a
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

/** What the menu that is open offers. */
const menuItems = () => [
  ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
];

/** A path's row on its choice's card, by the path's name. */
const rowOf = (name: string) =>
  document.querySelector<HTMLElement>(
    `[data-slot="workflow-canvas-step"][aria-label="${name}"]`
  );

/**
 * The canvas of `diagram`, its steps' apps named by `catalog`; what it was
 * asked to open; how often it rendered; and `redraw`, the canvas again as
 * the draft changes or another step opens.
 */
const drawn = async (
  diagram: WorkflowDiagram,
  catalog: readonly CatalogEntry[] = [],
  adding: Pick<
    ComponentProps<typeof WorkflowCanvas>,
    | "deciders"
    | "editing"
    | "onEnd"
    | "onTrigger"
    | "panel"
    | "summaries"
    | "tools"
    | "trigger"
    | "unsaved"
  > = {}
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
            onStep={(_task, id) => {
              opened.push(id);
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

/** Where step `id` of `routing` stands in the frame now, left and right. */
const boxOfCard = (id: string) => {
  const placed = layoutOf(routing).cards.find((each) => each.task.id === id);
  const { x, zoom } = view();
  const rest =
    document.querySelector("[data-slot='workflow-canvas-pane']")?.scrollLeft ??
    0;
  const left = (placed?.x ?? Number.NaN) * zoom + x - rest;
  return { left, right: left + (placed?.width ?? 0) * zoom };
};

/** Where the open step's panel, an `aside`, stands in the frame, and how tall it may be where it says so. */
const panelPlace = (): { left: number; top: number; most: number } => {
  const [left = 0, top = 0, most = 0] = [
    ...(document
      .querySelector("aside")
      ?.parentElement?.getAttribute("style")
      ?.matchAll(/(?<px>-?[\d.]+)px/gu) ?? []),
  ].map(({ groups }) => Number(groups?.px));
  return { left, top, most };
};

type Under = ReturnType<typeof useUnderFlow>;

/** A tool on the canvas that opens a window: `onStand` hears where that stands under the flow. */
const Tool = ({
  tall,
  onStand,
}: {
  /** How tall that window is with all it holds. */
  tall: number;
  onStand: (under: Under) => void;
}) => {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const under = useUnderFlow(button, open, tall);
  useEffect(() => {
    onStand(under);
  }, [onStand, under]);
  return (
    <button
      aria-label="Try it"
      onClick={() => {
        setOpen(!open);
      }}
      ref={button}
      type="button"
    />
  );
};

/** A drag's `type` event on `target`, going on to `to` as it leaves. */
const dragged = (
  target: Element,
  type: string,
  to: Element | null = null
): void => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    relatedTarget: to,
  });
  Object.defineProperty(event, "dataTransfer", { value: new DataTransfer() });
  act(() => {
    target.dispatchEvent(event);
  });
};

/** Step `id` as a test's trace has it once the run ended there. */
const failed = (id: string, ordinal: number): TraceStep => ({
  ordinal,
  task: id,
  item: null,
  state: "failed",
  attempts: 1,
  startedAt: "2026-12-21T10:00:00.000Z",
  endedAt: null,
  errorCode: null,
});

/** A builder who changes nothing. */
const builder = {
  locked: false,
  members: [],
  lackOf: () => null,
  onInsert: nothing,
  onDuplicate: nothing,
  onDelete: nothing,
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

/** The canvas of `diagram` in a frame `width` by `height`, with a tool on it: its view as it opened, and where the tool's window stands once open. */
const withTool = async (
  diagram: WorkflowDiagram,
  width: number,
  height: number,
  tall = 0
) => {
  const told: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class extends ResizeObserver {
      constructor(heard: ResizeObserverCallback) {
        super(heard);
        told.push(() => {
          heard([], this);
        });
      }
    }
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, width, height)
  );
  let under: Under;
  const onStand = (now: Under) => {
    under = now;
  };
  await drawn(diagram, [], { tools: <Tool onStand={onStand} tall={tall} /> });
  act(() => {
    for (const tell of told) {
      tell();
    }
  });
  const opened = view();
  await press("Try it");
  return { opened, under };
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

/** Every step's words, with its ways'. */
const everyWord = (): string =>
  wordsOf(document.querySelector("ol") ?? document.body);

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

/** What a screen reader hears of the path named `name` after that. */
const saidOf = (name: string): string | undefined => {
  const id = rowOf(name)?.getAttribute("aria-describedby") ?? "";
  return document.querySelector(`#${id}`)?.textContent;
};

/** The steps and paths of the list `list` as a screen reader comes to them: each by its name, with those in it. */
const outlineOf = (list: Element | null): unknown[] =>
  [...(list?.children ?? [])].map((item) => {
    const inner = [...item.children].filter(({ tagName }) => tagName === "OL");
    const name = item.getAttribute("aria-label");
    return inner.length === 0 ? name : [name, ...inner.flatMap(outlineOf)];
  });

/** The name of what has the focus. */
const menuFocused = () => document.activeElement?.getAttribute("aria-label");

/** That of all the canvas's steps. */
const outline = () =>
  outlineOf(document.querySelector("ol[aria-label='Steps']"));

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

/** What draws the tile of step `id`'s mark in its colour. */
const colourOf = (id: string): string | undefined =>
  card(id).querySelector("svg")?.closest("span[aria-hidden='true']")?.className;

describe("a workflow's canvas", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  it("opens with what starts it over its steps where all of it then shows at a size that reads, beside them where that shows it too or nothing does, and leaves it there as steps come", async () => {
    const simple = {
      tasks: [
        step("read"),
        step("route", "if", [scope("then", [step("ada")]), scope("else", [])]),
      ],
    };
    const measured = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "getBoundingClientRect"
    );
    const opens = async (width: number, height: number) => {
      Object.defineProperty(Element.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => new DOMRect(0, 0, width, height),
      });
      const { redraw } = await drawn(simple);
      const isOver = () => {
        const { lines, start } = layoutOf(simple, { stacked: true });
        const down = lines.find(({ from }) => from === start.id)?.d;
        return document.querySelector(`path[d="${down ?? ""}"]`) !== null;
      };
      const over = isOver();
      const { bounds } = layoutOf(simple, { stacked: over });
      const { x, zoom } = view();
      const pane = document.querySelector("[data-slot='workflow-canvas-pane']");
      const left = x - (pane?.scrollLeft ?? 0);
      await redraw(
        {
          tasks: [
            ...simple.tasks,
            step("next"),
            step("last", "if", [scope("then", [step("more")])]),
          ],
        },
        null
      );
      const stays = isOver() === over;
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      return {
        over,
        whole: left >= 0 && left + bounds.right * zoom <= width,
        reads: zoom >= 0.85,
        stays,
      };
    };
    try {
      expect({
        wide: await opens(1500, 900),
        medium: await opens(931, 940),
        low: await opens(931, 400),
        small: await opens(700, 900),
        phone: await opens(390, 760),
      }).toStrictEqual({
        wide: { over: false, whole: true, reads: true, stays: true },
        medium: { over: true, whole: true, reads: true, stays: true },
        low: { over: false, whole: false, reads: true, stays: true },
        small: { over: false, whole: false, reads: true, stays: true },
        phone: { over: true, whole: false, reads: true, stays: true },
      });
    } finally {
      Object.defineProperty(
        Element.prototype,
        "getBoundingClientRect",
        measured ?? {}
      );
    }
  });

  it("stands a tool's window under the whole flow, clear of the canvas's tools, moving the view up alone", async () => {
    const { opened, under } = await withTool(routing, 610, 740);
    const { bounds } = layoutOf(routing);
    const { x, y, zoom } = view();
    const rest =
      document.querySelector("[data-slot='workflow-canvas-pane']")?.scrollTop ??
      0;
    const down = (at: number) => at * zoom + y - rest;
    const { y: top = 0, most = 0 } = under ?? {};
    expect({
      underFlow: top > down(bounds.bottom),
      underTools: down(bounds.top) >= 72,
      overZoom: top + most <= 740 - 72,
      usable: most >= 320,
      up: y < opened.y,
      x,
      zoom,
    }).toStrictEqual({
      underFlow: true,
      underTools: true,
      overZoom: true,
      usable: true,
      up: true,
      x: opened.x,
      zoom: opened.zoom,
    });
  });

  it.each([
    { why: "the frame is low", width: 610, height: 420, tall: 0 },
    { why: "the frame is a phone's", width: 390, height: 760, tall: 0 },
    {
      why: "the window holds more than there is room for",
      width: 610,
      height: 740,
      tall: 600,
    },
  ])(
    "leaves a tool's window at its button, and the view where it was, where $why",
    async ({ width, height, tall }) => {
      const { opened, under } = await withTool(routing, width, height, tall);
      expect({ under, view: view() }).toStrictEqual({
        under: undefined,
        view: opened,
      });
    }
  );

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

    // In 400 by 300 pixels as small as it takes, in steps of 5%, though
    // never below 20%; in 2200 by 1200 whole, never above full size.
    expect({ small, large }).toStrictEqual({ small: 0.2, large: 1 });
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

  it("never lets the browser's own scroll to a card carry the drawing off: one that all shows stays where it is", async () => {
    await drawn(routing);
    sized(2200, 1200);
    await press("Fit to the screen");
    const start = view();
    const pane = document.querySelector("[data-slot='workflow-canvas-pane']");
    if (pane === null) {
      throw new Error("No pane drawn");
    }
    await act(async () => {
      // As it does to bring a card to the frame's far corner.
      pane.scrollLeft -= 700;
      pane.scrollTop -= 600;
      pane.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
    });
    expect(movedFrom(start)).toStrictEqual({ dx: 0, dy: 0, zoom: 1 });
  });

  it("opens a step's panel beside its card where there is no room under its block: at its end, clear of the steps before it, where the frame has room to spare, else on the side that moves the view least", async () => {
    const { redraw } = await drawn(routing, [], {
      panel: { content: "Its fields", onClose: nothing },
    });
    const { right } = boxOfCard("ada");
    /** How far the view moves as the step opens in a frame `width` wide. */
    const movedIn = async (width: number) => {
      await redraw(routing, null);
      const from = boxOfCard("ada").right;
      sized(width, 500);
      await redraw(routing, "ada");
      return { from, to: boxOfCard("ada").right };
    };
    const wide = await movedIn(right - 100);
    const tight = await movedIn(680);
    expect({ wide, tight }).toStrictEqual({
      // The panel's 360, its gap to the card and the room round it after it.
      wide: { from: right, to: right - 100 - 396 },
      // Whole there already: on, for the panel before it, rather than the
      // longer way back for it after.
      tight: { from: right - 100 - 396, to: 396 + 272 },
    });
  });

  it.each(["over", "review"])(
    "opens the panel of %s under its block where there is room, over no block and no line, and keeps it there as it grows",
    async (id) => {
      const invoice: WorkflowDiagram = {
        tasks: [
          step("read"),
          step("over", "if", [scope("then", [step("review")])]),
        ],
      };
      const { redraw } = await drawn(invoice, [], {
        editing: builder,
        panel: { content: <aside>Its fields</aside>, onClose: nothing },
      });
      sized(1500, 800);
      const tall = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockReturnValue(400);
      await redraw(invoice, id);
      const opened = { ...panelPlace(), view: view() };
      // More of it opens, and the draft is saved.
      tall.mockReturnValue(700);
      await redraw({ ...invoice }, id);
      const grown = { ...panelPlace(), view: view() };
      tall.mockRestore();

      const { stages, start, end, branches } = layoutOf(invoice, {
        adding: true,
      });
      const pane = document.querySelector("[data-slot='workflow-canvas-pane']");
      const { x, y, zoom } = view();
      const across = (at: number) => at * zoom + x - (pane?.scrollLeft ?? 0);
      const down = (at: number) => at * zoom + y - (pane?.scrollTop ?? 0);
      const over = [start, end, ...stages].filter(
        (box) =>
          across(box.x) < opened.left + 360 &&
          across(box.x + box.width) > opened.left &&
          down(box.y + box.height) > opened.top
      );
      // The way with no steps runs on under the block of the other.
      const line = down(branches.at(-1)?.port.y ?? Number.NaN);
      expect({
        over,
        clearOfLine: opened.top - line >= 24,
        whole: opened.most >= 400 && opened.top + opened.most <= 800 - 72,
        grown,
      }).toStrictEqual({
        over: [],
        clearOfLine: true,
        whole: true,
        grown: opened,
      });
    }
  );

  it.each([
    { frame: "a laptop's, its chat beside it", width: 610, wide: 400 },
    { frame: "a phone's", width: 390, wide: 366 },
  ])(
    "opens a branch's panel under the whole of its card where neither fits beside the other, $wide wide in $frame, in the middle under it or as near as the frame lets it",
    async ({ width, wide }) => {
      const { redraw } = await drawn(routing, [], {
        panel: { content: <aside>Its fields</aside>, onClose: nothing },
      });
      sized(width, 740);
      await redraw(routing, "route");
      const [ways] = layoutOf(routing).groups;
      const { x, y, zoom } = view();
      const pane = document.querySelector("[data-slot='workflow-canvas-pane']");
      const middle =
        ((ways?.x ?? 0) + (ways?.width ?? 0) / 2) * zoom +
        x -
        (pane?.scrollLeft ?? 0);
      const foot =
        ((ways?.y ?? 0) + (ways?.height ?? 0)) * zoom +
        y -
        (pane?.scrollTop ?? 0);
      const { left, top } = panelPlace();

      expect([Math.round(left), Math.round(top)]).toStrictEqual([
        Math.round(
          Math.max(12, Math.min(width - wide - 12, middle - wide / 2))
        ),
        Math.round(foot + 12),
      ]);
    }
  );

  it("keeps the whole card in a phone's frame as its panel opens under it, where the browser scrolled to the card and has yet to say so", async () => {
    const { redraw } = await drawn(routing, [], {
      panel: { content: <aside>Its fields</aside>, onClose: nothing },
    });
    sized(390, 740);
    const pane = document.querySelector("[data-slot='workflow-canvas-pane']");
    if (pane === null) {
      throw new Error("No pane drawn");
    }
    // As a press by a screen reader or focus does; its event comes a frame later.
    pane.scrollLeft += boxOfCard("ada").right - 390;
    await redraw(routing, "ada");
    const opened = boxOfCard("ada");
    await act(async () => {
      pane.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
    });
    const { left, right } = boxOfCard("ada");

    expect({
      whole: left >= 12 && right <= 390 - 12,
      moved: left - opened.left,
      zoom: view().zoom,
    }).toStrictEqual({ whole: true, moved: 0, zoom: 1 });
  });

  it("brings a step's block header clear of what floats over the canvas's top as its panel opens under it, where the frame is tall enough, and keeps the whole card in view where it isn't", async () => {
    const { redraw } = await drawn(routing, [], {
      panel: { content: <aside>Its fields</aside>, onClose: nothing },
    });
    const tall = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(300);
    /** Where the card of `id` and its block's header stand once it opens in a frame `height` tall. */
    const opened = async (height: number) => {
      await redraw(routing, null);
      sized(390, height);
      await redraw(routing, "ada");
      const { cards, stages } = layoutOf(routing);
      const placed = cards.find(({ task }) => task.id === "ada");
      const block = stages.find(({ id }) => id === "ada");
      const { y, zoom } = view();
      const rest =
        document.querySelector("[data-slot='workflow-canvas-pane']")
          ?.scrollTop ?? 0;
      return {
        header: (block?.y ?? 0) * zoom + y - rest,
        top: (placed?.y ?? 0) * zoom + y - rest,
        foot: ((placed?.y ?? 0) + (placed?.height ?? 0)) * zoom + y - rest,
      };
    };
    const roomy = await opened(580);
    const short = await opened(500);
    tall.mockRestore();

    // The tools end 56 down; the panel, 12 under the card, stands on the foot's 72.
    expect({
      roomy: [roomy.header >= 72, roomy.foot <= 580 - 300 - 84],
      short: [short.top >= 72, short.foot <= 500 - 275 - 84],
    }).toStrictEqual({ roomy: [true, true], short: [true, true] });
  });

  it("goes back to a size that reads as a step is opened from the whole of a drawing shown small", async () => {
    const { redraw } = await drawn(routing, [], {
      panel: { content: "Its fields", onClose: nothing },
    });
    sized(760, 500);
    await press("Fit to the screen");
    const small = view().zoom;
    await redraw(routing, "ada");
    expect({ small: small < 0.85, opened: view().zoom }).toStrictEqual({
      small: true,
      opened: 0.85,
    });
  });

  it("closes the open step as it fits the whole drawing, by its own Close, and leaves focus on Fit", async () => {
    let closed = 0;
    const { redraw } = await drawn(routing, [], {
      panel: {
        content: "Its fields",
        onClose: () => {
          closed += 1;
        },
      },
    });
    sized(1200, 800);
    await redraw(routing, "ada");
    const fit = document.querySelector<HTMLButtonElement>(
      "button[aria-label='Fit to the screen']"
    );
    act(() => {
      fit?.focus();
    });
    await press("Fit to the screen");
    await redraw(routing, null);
    expect({ closed, focus: document.activeElement === fit }).toStrictEqual({
      closed: 1,
      focus: true,
    });
  });

  it("carries a step past others to the one it is dropped on, and moves none dropped on itself or let go elsewhere", async () => {
    const moves: string[][] = [];
    const steps = { tasks: ["a", "b", "c"].map((id) => step(id)) };
    await drawn(steps, [], {
      editing: {
        ...builder,
        onMove: (task, beside) => {
          moves.push([task.id, beside.id]);
        },
      },
    });
    dragged(card("a"), "dragstart");
    dragged(card("b"), "dragover");
    // On to its own words, then off it, over the ground, and on to the next.
    dragged(card("b"), "dragleave", card("b").firstElementChild);
    dragged(card("b"), "dragleave");
    dragged(card("c"), "dragover");
    dragged(card("c"), "drop");
    dragged(card("a"), "dragend");
    // Back where it was, past another.
    dragged(card("a"), "dragstart");
    dragged(card("b"), "dragover");
    dragged(card("b"), "dragleave");
    dragged(card("a"), "dragover");
    dragged(card("a"), "drop");
    dragged(card("a"), "dragend");
    // Let go of over nothing: the next drop is no longer its.
    dragged(card("a"), "dragstart");
    dragged(card("a"), "dragend");
    dragged(card("b"), "drop");
    expect(moves).toStrictEqual([["a", "c"]]);
  });

  it("offers to find one of a few steps only where the frame can't show them all, wherever the view stands", async () => {
    const few: WorkflowDiagram = {
      tasks: [
        step("route", "if", [scope("then", [step("yes")]), scope("else", [])]),
      ],
    };
    const finds: (boolean | null)[] = [];
    for (const width of [1400, 390]) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after another
      await withTool(few, width, 800);
      const button = [
        ...document.querySelectorAll('[aria-label="Find a step"]'),
      ].at(-1);
      finds.push(button === undefined ? null : !button.closest("[hidden]"));
    }
    expect(finds).toStrictEqual([false, true]);
  });

  it("finds a step by its name, tells two of one name apart by the way they are on, and opens the one picked as its card does", async () => {
    const twins: WorkflowDiagram = {
      tasks: [
        step("first"),
        step("route", "if", [
          scope("then", [{ ...step("yes"), label: "Tell them" }]),
          scope("else", [{ ...step("no"), label: "Tell them" }]),
        ]),
      ],
    };
    const { opened } = await drawn(twins);
    await press("Find a step");
    const options = [
      ...document.querySelectorAll<HTMLElement>("[role='option']"),
    ];
    const listed = options.map(({ textContent }) => textContent);
    await pointerClick(options[3] ?? document.body);
    expect({ listed, opened }).toStrictEqual({
      listed: [
        "firstWait",
        "routeYes or no, by a rule",
        "Tell themYes · route",
        "Tell themNo · route",
      ],
      opened: ["no"],
    });
  });

  it("moves the keys on to a step's own panel, by its name, as it opens from the keyboard, and back to its card on Escape", async () => {
    let closed = 0;
    const { redraw } = await drawn(routing, [], {
      panel: {
        content: <aside aria-label="Its settings" />,
        onClose: () => {
          closed += 1;
        },
      },
    });
    sized(1200, 800);
    await act(async () => {
      card("ada").focus();
      await Promise.resolve();
    });
    await key(card("ada"), "Enter");
    await redraw(routing, "ada");
    const on = document.activeElement;
    const name = on?.getAttribute("aria-label");
    if (on instanceof HTMLElement) {
      await key(on, "Escape");
    }
    expect({ name, closed }).toStrictEqual({ name: "Its settings", closed: 1 });
  });

  it("says of what starts it, of its End and of a step that what was typed in their panels isn't saved, to a screen reader too", async () => {
    await drawn(routing, [], {
      onTrigger: nothing,
      onEnd: nothing,
      unsaved: [START_ID, END_ID, "ada"],
    });
    const unsaved = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-slot='workflow-canvas-step']"
      ),
    ]
      .filter(({ textContent }) => textContent.includes("Not saved yet"))
      .map((each) => {
        const label = each.getAttribute("aria-label");
        // Its words name it, unless it has a name of its own: then they describe it.
        const words =
          label === null
            ? each
            : document.querySelector(
                `[id="${each.getAttribute("aria-describedby") ?? ""}"]`
              );
        return [
          label ?? "",
          words?.textContent.includes("Not saved yet") === true,
        ];
      });

    expect(unsaved).toStrictEqual([
      ["What starts it: Starts", true],
      ["", true],
      ["", true],
    ]);
  });

  it.each([
    { proof: "its way taken", empty: false, seen: ["read", "log"], says: true },
    // What it shows is the first part of the run, gone on past the branch.
    {
      proof: "its way taken, though the trace is cut short later",
      empty: false,
      seen: ["read", "log"],
      truncated: true,
      says: true,
    },
    { proof: "either of two empty ways", empty: true, seen: ["read", "log"] },
    {
      proof: "a trace cut short before the run goes on",
      empty: false,
      seen: ["read"],
      truncated: true,
    },
  ])(
    "says of a branch which way the test went only where that is proven: $proof",
    async ({ empty, seen, truncated = false, says = false }) => {
      await drawn(
        {
          tasks: [
            step("read", "call"),
            step("urgent", "if", [
              scope("then", empty ? [] : [step("send", "call")]),
              scope("else", []),
            ]),
            step("log", "call"),
          ],
        },
        [],
        {
          editing: {
            ...builder,
            trace: {
              runId: "run",
              draftRevision: 1,
              status: "completed",
              truncated,
              steps: seen.map((id, index) => ({
                ...failed(id, index),
                state: "reached",
              })),
            },
          },
        }
      );

      expect({
        urgent: said("urgent")?.includes("The test went this way: No"),
        any: ["urgent", "log"].some(
          (id) => said(id)?.includes("The test") === true
        ),
      }).toStrictEqual({ urgent: says, any: says });
    }
  );

  it.each([
    { trigger: null, line: "By hand or from a chat" },
    { trigger: "schedule" as const, line: "On a schedule" },
    {
      trigger: "schedule" as const,
      moreTriggers: 2,
      line: "On a schedule · 2 more",
    },
    // None of them can start it: said in place of how many there are.
    {
      trigger: "email" as const,
      moreTriggers: 1,
      startsBlocked: true,
      line: "When an email arrives · Not active yet",
    },
    // Not told to this reader: nothing is said twice instead.
    { trigger: undefined, line: undefined },
  ])(
    "says what starts it as the End says what it gives back, once: $line",
    async ({ line, ...starts }) => {
      await drawn(routing, [], { ...starts, onTrigger: nothing });
      const start = document.querySelector<HTMLElement>(
        "button[aria-label^='What starts it']"
      );
      const words = [...(start?.querySelectorAll("span") ?? [])]
        .filter((each) => each.childElementCount === 0)
        .map(({ textContent }) => textContent)
        .filter((text) => text !== "");

      expect({
        words,
        name: start?.getAttribute("aria-label"),
        frame: document
          .querySelector("[data-slot='workflow-canvas-world']")
          ?.textContent.includes("Trigger"),
      }).toStrictEqual({
        words: ["Start", ...(line === undefined ? [] : [line])],
        name: `What starts it: ${line ?? "Starts"}`,
        frame: false,
      });
    }
  );

  it("says a stop the draft meant stopped the run, and a step that broke failed", async () => {
    const steps = {
      tasks: [step("call", "call"), step("halt", "raise")],
    };
    await drawn(steps, [], {
      editing: {
        ...builder,
        trace: {
          runId: "run",
          draftRevision: 1,
          status: "failed",
          truncated: false,
          steps: [failed("call", 0), failed("halt", 1)],
        },
      },
    });
    expect(["call", "halt"].map((id) => card(id).textContent)).toStrictEqual([
      "callFailed",
      "haltStopped",
    ]);
  });

  it("says of a step that finishes the run early that it does, beside how its test went", async () => {
    const steps = {
      tasks: [
        step("route", "if", [
          scope("then", [step("paid", "end")]),
          scope("else", [step("held", "end")]),
        ]),
      ],
    };
    await drawn(steps, [], {
      editing: {
        ...builder,
        trace: {
          runId: "run",
          draftRevision: 1,
          status: "completed",
          truncated: false,
          steps: [{ ...failed("paid", 0), state: "reached" }],
        },
      },
    });
    expect(["paid", "held"].map((id) => card(id).textContent)).toStrictEqual([
      "paidDone Finishes the run",
      "heldSkipped Finishes the run",
    ]);
  });

  it("says a step in its own words where its reader may know them, else what such a step does", async () => {
    const steps = {
      tasks: [
        step("review", "generate"),
        { ...step("pause"), detail: "3 days" },
        { ...step("halt", "raise"), detail: "order.not_found" },
      ],
    };
    await drawn(steps, [], {
      summaries: new Map([["review", "Draft a short reply."]]),
    });
    expect(
      ["review", "pause", "halt"].map((id) => card(id).textContent)
    ).toStrictEqual([
      "reviewDraft a short reply.",
      "pauseWait · 3 days",
      "haltStops the run · Order not found",
    ]);
  });

  it("says who decides under what they are asked, until it says something of its own to act on", async () => {
    const steps = { tasks: [step("ask", "decide"), step("held", "decide")] };
    await drawn(steps, [], {
      summaries: new Map([
        ["ask", "Ready to send?"],
        ["held", "Ready to pay?"],
      ]),
      deciders: new Map([
        ["ask", "Admins · 1 day"],
        ["held", "Admins"],
      ]),
      unsaved: ["held"],
    });
    expect(["ask", "held"].map((id) => card(id).textContent)).toStrictEqual([
      "askReady to send?Admins · 1 day",
      "heldNot saved yet",
    ]);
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
      stop: "Ends the run as failed and says why",
      maybe:
        "Ends the run as failed and says why. Only if its condition holds. Then file",
      // Its ways hold steps, which say where they go on.
      check: "Goes one way or the other on a rule",
    });
  });

  it("says where a step that branches goes on only by a way with no steps, and that a loop's steps go on to its next item", async () => {
    const path = (id: string, then: DiagramTask[], no: DiagramTask) =>
      step(id, "if", [
        { ...scope("then", then), name: id },
        scope("else", [no]),
      ]);
    await drawn({
      tasks: [
        // No `else` at all, as core draws one the draft doesn't hold.
        step("check", "if", [scope("then", [step("review")])]),
        step("open", "if", [scope("then", []), scope("else", [])]),
        step("loop", "forEach", [scope("each", [step("file")])]),
        path("small", [step("pay")], path("large", [], step("rest", "end"))),
      ],
    });
    const goesOn = (id: string) => said(id)?.split(". ").slice(1);

    expect({
      check: goesOn("check"),
      review: goesOn("review"),
      open: goesOn("open"),
      loop: goesOn("loop"),
      file: goesOn("file"),
      small: said("small"),
      pay: goesOn("pay"),
      large: saidOf("large"),
    }).toStrictEqual({
      check: ["No: Then open"],
      review: ["Then open"],
      open: ["Then loop"],
      loop: ["When done: Then small"],
      file: ["Next item"],
      // Each of its paths says its own.
      small: "",
      pay: ["Ends the workflow"],
      large: "Ends the workflow",
    });
  });

  it("says of no step past one that always stops where the run goes on, as it never comes there", async () => {
    await drawn({
      tasks: [step("look"), step("stop", "raise"), step("rest"), step("last")],
    });
    expect(
      ["look", "rest", "last"].map((id) => said(id)?.split(". ").at(1))
    ).toStrictEqual(["Then stop", undefined, undefined]);
  });

  it("adds a step before or after one from its menu, wherever one may go and nowhere past what ends the run", async () => {
    const added: unknown[] = [];
    await drawn(
      {
        tasks: [
          step("look"),
          step("route", "if", [
            scope("then", [step("ada"), step("stop", "end")]),
            scope("else", []),
          ]),
        ],
      },
      [],
      {
        editing: {
          locked: false,
          members: [],
          lackOf: () => null,
          onInsert: (at, choice) => {
            added.push([at, choice.kind]);
          },
          onDuplicate: nothing,
          onDelete: nothing,
        },
      }
    );
    const offered: Record<string, string[]> = {};
    for (const id of ["look", "route", "ada", "stop"]) {
      // oxlint-disable-next-line no-await-in-loop -- one menu after another
      await press(`More for ${id}`);
      offered[id] = menuItems()
        .map(({ textContent }) => textContent)
        .filter((words) => words.startsWith("Add step"));
      // oxlint-disable-next-line no-await-in-loop -- as above
      await press(`More for ${id}`);
    }
    await press("More for route");
    await pointerClick(
      menuItems().find(({ textContent }) => textContent === "Add step after") ??
        document.body
    );
    const typesIn = document.activeElement?.getAttribute("aria-label");
    await pointerClick(
      [...document.querySelectorAll<HTMLElement>("[role='option']")].find(
        ({ textContent }) => textContent.startsWith("Wait")
      ) ?? document.body
    );
    const both = ["Add step before", "Add step after"];

    expect({ offered, typesIn, added }).toStrictEqual({
      offered: { look: both, route: both, ada: both, stop: [both[0]] },
      typesIn: "Search steps",
      added: [[{ step: null, path: "steps", index: 2 }, "wait"]],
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

  it("says its steps and their ways in the language the person switches to", async () => {
    await drawn(routing);
    const before = everyWord();
    await act(async () => {
      i18n.loadAndActivate({ locale: "nl", messages: dutch });
      await Promise.resolve();
    });
    const after = everyWord();
    act(() => {
      i18n.loadAndActivate({ locale: "en", messages: {} });
    });

    expect(before).toContain("Yes or no, by a ruleYes");
    expect(after).toContain("Ja of nee, volgens een regelJa");
    expect(after).not.toContain("Wait");
  });

  it("opens a step of 200, or says one isn't saved, without drawing the others again", async () => {
    const read: string[] = [];
    const many: WorkflowDiagram = {
      tasks: Array.from({ length: 200 }, (_, index) => {
        const id = `step${String(index)}`;
        return {
          ...step(id),
          // Read as its card is drawn, and by nothing else.
          get guarded() {
            read.push(id);
            return false;
          },
        };
      }),
    };
    const editing: ComponentProps<typeof WorkflowCanvas>["editing"] = {
      locked: false,
      members: [],
      lackOf: () => null,
      onInsert: nothing,
      onDuplicate: nothing,
      onDelete: nothing,
    };
    const unsaved = ["step3"];
    const onStep = nothing;
    const names = catalogOf([]);
    const adding = { catalog: names, editing, onStep };
    const { redraw } = await drawn(many, [], adding);
    const first = new Set(read).size;
    read.length = 0;
    await redraw(many, "step7");
    const opening = new Set(read);
    read.length = 0;
    Object.assign(adding, { unsaved });
    await redraw(many, "step7");

    expect({
      first,
      others: [...opening].filter((id) => id !== "step7"),
      unsaved: [...new Set(read)].filter((id) => id !== "step3"),
      menus: [
        ...document.querySelectorAll("[data-slot='workflow-canvas-menu']"),
      ].length,
    }).toStrictEqual({ first: 200, others: [], unsaved: [], menus: 200 });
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
        "servedLedger · Send",
        "ownMicrosoft 365 · Send",
        "unlistedUnlisted · Send",
        "unknownUnknown · Send",
        "notesNotes · Send",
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

  it("marks a step in the colour of the group it is added from", async () => {
    // Not by its action: an app has some called `read` too.
    const reads = { ...step("read", "call"), detail: "mail · read" };
    await drawn({
      tasks: [
        step("ask", "generate"),
        step("approve", "decide"),
        { ...step("search", "call"), builtin: "brain" },
        { ...step("open", "call"), builtin: "files" },
        { ...step("write", "call"), builtin: "teammate" },
        step("send", "call"),
        reads,
        step("pause", "wait"),
        step("loop", "forEach"),
        step("finish", "end"),
      ],
    });
    const groups = [
      ["ask", "approve", "search", "open", "write"],
      ["send", "read"],
      ["pause", "loop", "finish"],
    ].map((ids) => [...new Set(ids.map(colourOf))]);

    expect({
      perGroup: groups.map(({ length }) => length),
      apart: new Set(groups.flat()).size,
    }).toStrictEqual({ perGroup: [1, 1, 1], apart: 3 });
  });

  it("says each fact of a choice once: each path by its name now and its rule, each outcome by its name", async () => {
    const path = (id: string, name: string, no: DiagramTask): DiagramTask =>
      step(id, "if", [
        { ...scope("then", [step(`${id}Done`, "end")]), name },
        scope("else", [no]),
      ]);
    const diagram = {
      tasks: [
        path("first", "Small", path("second", "Large", step("rest", "end"))),
      ],
    };
    const { opened, redraw } = await drawn(diagram, [], {
      unsaved: ["first"],
      summaries: new Map([
        ["first", "Total ≤ 10"],
        ["second", "Total ≤ 20"],
      ]),
    });
    const [own, rule] = [rowOf("Small"), rowOf("Large")];
    const head = document.querySelector<HTMLElement>(
      '[data-pointer="/steps/first"] > [data-slot="workflow-canvas-step"]'
    );
    for (const pressed of [
      head,
      own,
      rule,
      // The way none of them leads to opens the one outcome it has.
      [...document.querySelectorAll("button")].find(
        ({ textContent }) => textContent === "Otherwise"
      ),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- pressed one after another
      await act(async () => {
        pressed?.click();
        await Promise.resolve();
      });
    }
    const { textContent } = document.body;
    const pressedNow = () =>
      [head, own, rule].map((each) => each?.getAttribute("aria-pressed"));
    await redraw(diagram, "first");
    const whole = pressedNow();
    await redraw(diagram, firstPathOf("first"));

    expect({
      head: ["first", "Not saved yet"].filter(
        (words) => head?.textContent.includes(words) !== true
      ),
      pressed: [whole, pressedNow()],
      opened,
      row: rule?.closest("li")?.getAttribute("aria-label"),
      words: [
        "Small",
        "Total ≤ 10",
        "Large",
        "Total ≤ 20",
        "Otherwise",
        "rest",
      ].filter((words) => !textContent.includes(words)),
      first: said("first"),
      finishes: textContent.includes("Finishes the run"),
      end: textContent.includes("Workflow finishes"),
    }).toStrictEqual({
      head: [],
      pressed: [
        ["true", "false", "false"],
        ["false", "true", "false"],
      ],
      opened: ["first", firstPathOf("first"), "second", "rest"],
      row: "Large",
      words: [],
      first: "",
      finishes: false,
      end: false,
    });
  });

  it("reads the paths of a choice one after another as they are checked, each with its steps, then Otherwise once, and says of one with none where it goes on", async () => {
    const path = (
      id: string,
      steps: DiagramTask[],
      no: DiagramTask[]
    ): DiagramTask =>
      step(id, "if", [
        { ...scope("then", steps), name: `Path ${id}` },
        scope("else", no),
      ]);
    const choice = (no: DiagramTask[]): WorkflowDiagram => ({
      tasks: [
        path(
          "one",
          [step("ask")],
          [
            path(
              "two",
              [routing.tasks[0] ?? step("route")],
              [path("three", [], no)]
            ),
          ]
        ),
        step("last"),
      ],
    });
    const { redraw } = await drawn(choice([step("explain")]), [], {
      summaries: new Map([["three", "Days > 48"]]),
    });
    const filled = outline();
    const words = [said("one"), saidOf("Path one"), saidOf("Path three")];
    await redraw(choice([]), null);
    const otherwise = document.querySelector("li[aria-label='Otherwise']");

    expect({
      filled,
      words,
      empty: outline().at(0),
      otherwise: otherwise?.textContent,
      buttons: ["one", "two", "three"].map(
        (name) =>
          document.querySelectorAll(`button[aria-label="Path ${name}"]`).length
      ),
    }).toStrictEqual({
      filled: [
        [
          "one",
          ["Path one", "ask"],
          ["Path two", ["route", "ada", "other"]],
          "Path three",
          ["Otherwise", "explain"],
        ],
        "last",
      ],
      words: ["", "", "Days > 48. Then last"],
      empty: [
        "one",
        ["Path one", "ask"],
        ["Path two", ["route", "ada", "other"]],
        "Path three",
        "Otherwise",
      ],
      otherwise: "Then last",
      buttons: [1, 1, 1],
    });
  });

  it("keeps the focus on a path's menu at its place in the order as another path takes that", async () => {
    const paths = (
      [name = "", ...rest]: readonly string[],
      at = "/steps/0"
    ): DiagramTask => ({
      ...step(at === "/steps/0" ? "size" : name, "if", [
        { ...scope("then", []), name },
        scope("else", rest.length === 0 ? [] : [paths(rest, `${at}/else/0`)]),
      ]),
      pointer: at,
    });
    const { redraw } = await drawn(
      { tasks: [paths(["Small", "Medium", "Large"])] },
      [],
      {
        editing: {
          locked: false,
          members: [],
          lackOf: () => null,
          onInsert: nothing,
          onDuplicate: nothing,
          onDelete: nothing,
          onMovePath: nothing,
        },
      }
    );
    act(() => {
      document
        .querySelector<HTMLElement>('[aria-label="More for Medium"]')
        ?.focus();
    });
    const before = menuFocused();
    await redraw({ tasks: [paths(["Small", "Large", "Medium"])] }, null);
    const down = menuFocused();
    await redraw({ tasks: [paths(["Large", "Medium", "Small"])] }, null);

    expect([before, down, menuFocused()]).toStrictEqual([
      "More for Medium",
      "More for Large",
      "More for Medium",
    ]);
  });

  it("says a branch's rule once, on its Yes, which opens the branch by a press or a key, and finds the branch alone", async () => {
    const rule = "Total > 500";
    const { opened, redraw } = await drawn(routing, [], {
      summaries: new Map([["route", rule]]),
    });
    const yes = rowOf("Yes");
    const described = yes?.getAttribute("aria-describedby") ?? "";
    await act(async () => {
      yes?.click();
      await Promise.resolve();
    });
    await act(async () => {
      card("route").focus();
      await Promise.resolve();
    });
    await key(card("route"), "ArrowDown");
    const reached = document.activeElement;
    await act(async () => {
      // A browser clicks the button in focus on Enter, where nothing takes the key.
      const goes = reached?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
      if (goes === true && reached instanceof HTMLButtonElement) {
        reached.click();
      }
      await Promise.resolve();
    });
    await press("Find a step");
    const found = [...document.querySelectorAll("[role='option']")].map(
      ({ textContent }) => textContent
    );
    await redraw(routing, "route");

    expect({
      head: card("route").textContent,
      yes: yes?.textContent,
      title: yes?.title,
      described: document.querySelector(`#${described}`)?.textContent,
      reached: reached?.getAttribute("aria-label"),
      opened,
      found,
      open: card("route").getAttribute("aria-pressed"),
    }).toStrictEqual({
      head: "route",
      yes: `Yes${rule}`,
      title: rule,
      described: rule,
      reached: "Yes",
      opened: ["route", "route"],
      found: [
        `route${rule}`,
        "adaYes · route",
        "otherNo · route",
        "finishedWait",
      ],
      open: "true",
    });
  });

  it("keeps the dot of a rule on two lines off the start of the second, and its plain words everywhere else, to search by too", async () => {
    const rule = "Read the invoice · Total > 500";
    await drawn(routing, [], { summaries: new Map([["route", rule]]) });
    const yes = rowOf("Yes");
    const described = yes?.getAttribute("aria-describedby") ?? "";
    await press("Find a step");

    expect({
      yes: yes?.textContent,
      title: yes?.title,
      described: document.querySelector(`#${described}`)?.textContent,
      found: document.querySelector("[role='option']")?.textContent,
    }).toStrictEqual({
      yes: "YesRead the invoice\u00A0· Total > 500",
      title: rule,
      described: rule,
      found: `route${rule}`,
    });
  });

  it("says what a branch does on its own card where its rule isn't known", async () => {
    await drawn(routing);

    expect(
      [card("route"), rowOf("Yes")].map((each) => each?.textContent)
    ).toStrictEqual(["routeYes or no, by a rule", "Yes"]);
  });

  it("opens what the workflow gives back from what starts it, where no way comes to its End", async () => {
    let opened = 0;
    await drawn({ tasks: [step("done", "end")] }, [], {
      onEnd: () => {
        opened += 1;
      },
    });
    const gives = document.querySelector<HTMLElement>(
      '[data-slot="workflow-canvas-step"][aria-label="What it gives back"]'
    );
    await act(async () => {
      gives?.click();
      await Promise.resolve();
    });
    expect(opened).toBe(1);
  });

  it("moves a path of a choice by hand and adds one, only as its builder may", async () => {
    const path = (id: string, no: DiagramTask): DiagramTask =>
      step(id, "if", [
        { ...scope("then", [step(`${id}Done`, "end")]), name: id },
        scope("else", [no]),
      ]);
    const diagram = {
      tasks: [path("one", path("two", path("three", step("rest", "end"))))],
    };
    const calls: unknown[] = [];
    const editing = {
      locked: false,
      members: [],
      lackOf: () => null,
      onInsert: nothing,
      onDuplicate: nothing,
      onDelete: nothing,
    };
    await drawn(diagram, [], { editing });
    const plain = [
      document.body.textContent.split("Takes the first path that fits").length -
        1,
      rowOf("one")?.getAttribute("draggable"),
      document.querySelector('[aria-label="Add a path to one"]'),
      document.querySelector('[aria-label="More for two"]'),
    ];
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await drawn(diagram, [], {
      editing: {
        ...editing,
        onAddPath: (id: string) => {
          calls.push(["add", id]);
        },
        onMovePath: (...moved: unknown[]) => {
          calls.push(moved);
        },
      },
    });
    const drag = (on: string, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Reflect.set(event, "dataTransfer", { setData: nothing });
      act(() => {
        rowOf(on)?.dispatchEvent(event);
      });
    };
    drag("one", "dragstart");
    drag("three", "dragover");
    drag("three", "drop");
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Add a path to one"]')
        ?.click();
      await Promise.resolve();
    });

    expect({ plain, calls }).toStrictEqual({
      // Said once, on the choice's card.
      plain: [1, null, null, null],
      calls: [
        ["one", 0, 2],
        ["add", "one"],
      ],
    });
  });
});
