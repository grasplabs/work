// @vitest-environment happy-dom
import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { WorkflowCanvas } from "./workflow-canvas.tsx";

// A workflow's canvas, as a person moves round it: what it does with the
// UI SDK's viewport and roving focus (both from @ui-sdk/core, the
// viewport marked experimental there), pinned here so an update of the
// SDK that changes them fails: the arrow keys go to the nearest step that
// way, a press opens it, the zoom keys zoom, the wheel and a drag on the
// empty ground pan, Fit shows the whole drawing; and a pan or a zoom of a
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
  label: null,
  detail: null,
  guarded: false,
  next: { kind: "continue" },
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, next: null, tasks });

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

/** The canvas of `diagram`; what it was asked to open; how often it rendered. */
const drawn = async (diagram: WorkflowDiagram) => {
  const opened: string[] = [];
  const renders = { count: 0 };
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Profiler
          id="canvas"
          onRender={() => {
            renders.count += 1;
          }}
        >
          <WorkflowCanvas
            chosen={null}
            diagram={diagram}
            label="Diagram"
            onStep={(task) => {
              opened.push(task.id);
            }}
          />
        </Profiler>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  return { opened, renders };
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

const focused = (): string | null | undefined =>
  document.activeElement?.closest("li")?.getAttribute("aria-label");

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
      // Beside it; under it; straight up, past the ways, to the step
      // they leave from; and down to the left of that.
      moves: ["other", "finished", "route", "ada"],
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
    const fit = document.querySelector<HTMLButtonElement>(
      "button[aria-label='Fit to view']"
    );
    await act(async () => {
      fit?.click();
      await Promise.resolve();
    });
    const { zoom } = view();

    // The drawing with the room round it is 608 by 576 canvas units; with
    // 48 pixels kept on each side, 304 by 204 pixels of the frame show it:
    // its height decides.
    expect(zoom).toBe(204 / 576);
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
    await key(card("step0"), "+");

    expect({
      steps: document.querySelectorAll("[data-slot='workflow-canvas-step']")
        .length,
      moved: movedFrom(start),
      rendersSincePanning: renders.count - before,
    }).toStrictEqual({
      steps: 200,
      // Panned by the wheel, then zoomed about the frame's corner.
      moved: { dx: -125, dy: -625, zoom: 1.25 },
      rendersSincePanning: 0,
    });
  });
});
