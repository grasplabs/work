import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// The workflow card board's connectors (concept/workflow-canvas): every
// port is drawn where its line ends, centred on its card's edge, in every
// connector style, on Referentie's light cards and Inkt's ink, at rest and
// while its card is hovered, and in the snapping demo's every phase. A
// port that grows on hover or while it is snapped to grows about its own
// centre: it never leaves the line or the edge. Measured in the browser,
// as drawn, within half a pixel. A step dropped onto a line takes its
// column's width and centre, and no line ever runs through a card.

/** How far a centre may stand from where it belongs. */
const within = 0.5;

/** What a board measured: how many ports, and each one out of place. */
interface Measured {
  ports: number;
  faults: string[];
}

/** Every port in `container` against its anchor, its card's edge and the nearest line end; every
 * column's cards against its axis and width; every line against the cards' boxes. */
const measure = async (container: Locator): Promise<Measured> =>
  await container.evaluate((element, near) => {
    // The canvas is the element that holds the lines' drawing.
    let canvas: HTMLElement | null =
      element instanceof HTMLElement ? element : null;
    while (canvas !== null && canvas.querySelector(":scope > svg") === null) {
      canvas = canvas.parentElement;
    }
    if (canvas === null) {
      return { ports: 0, faults: ["no canvas"] };
    }
    const root = canvas;
    const frame = root.getBoundingClientRect();
    const drawing = root.querySelector(":scope > svg");
    const sheet = drawing?.getBoundingClientRect() ?? frame;
    const paths = [...(drawing?.querySelectorAll("path") ?? [])];
    const onSheet = (point: DOMPoint) =>
      [sheet.left + point.x, sheet.top + point.y] as const;
    const ends = paths.flatMap((path) =>
      [
        path.getPointAtLength(0),
        path.getPointAtLength(path.getTotalLength()),
      ].map(onSheet)
    );
    const cardOf = (step: string) =>
      (
        root.querySelector(`[data-step="${step}"]`) ??
        root.querySelector(`[data-mini="${step}"]`)
      )?.getBoundingClientRect();
    const portFaults = (port: HTMLElement): string[] => {
      const box = port.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const name = port.dataset.port ?? "";
      const anchor = Math.hypot(
        x - frame.left - Number(port.dataset.x),
        y - frame.top - Number(port.dataset.y)
      );
      const card = cardOf(port.dataset.portStep ?? "");
      const side = port.dataset.portSide ?? "";
      const edge =
        card === undefined
          ? undefined
          : {
              top: y - card.top,
              bottom: y - card.bottom,
              left: x - card.left,
              right: x - card.right,
            }[side];
      const nearest = Math.min(
        ...ends.map(([endX, endY]) => Math.hypot(endX - x, endY - y))
      );
      return [
        anchor > near ? `${name}: its centre is off its anchor` : "",
        edge === undefined || Math.abs(edge) > near
          ? `${name}: not on its card's ${side} edge`
          : "",
        ends.length > 0 && nearest > near
          ? `${name}: no line ends at its centre`
          : "",
      ].filter((fault) => fault !== "");
    };
    // A step still carried is free of the column until it is dropped.
    const free = (card: HTMLElement) =>
      card.closest("[data-ai-board]") !== null ||
      card.parentElement?.closest("[data-step]") !== null ||
      (card.dataset.snapPalette === "" && root.dataset.phase === "carry");
    const cards = [
      ...root.querySelectorAll<HTMLElement>("[data-step], [data-mini]"),
    ]
      .filter((card) => !free(card))
      .map((card) => ({
        name: card.dataset.step ?? card.dataset.mini ?? "",
        box: card.getBoundingClientRect(),
        pill: card.dataset.step === "end",
      }));
    // A column: the cards whose boxes overlap across, the end pill aside.
    const columns = new Map<number, typeof cards>();
    for (const card of cards.filter((each) => !each.pill)) {
      const key =
        [...columns.keys()].find(
          (left) =>
            left < card.box.right && card.box.left < left + card.box.width
        ) ?? card.box.left;
      columns.set(key, [...(columns.get(key) ?? []), card]);
    }
    const columnFaults = [...columns.values()].flatMap(([first, ...rest]) =>
      rest.flatMap((card) => {
        const axis = (first?.box.left ?? 0) + (first?.box.width ?? 0) / 2;
        return [
          Math.abs(card.box.left + card.box.width / 2 - axis) > near
            ? `${card.name}: its centre is off its column's axis`
            : "",
          Math.abs(card.box.width - (first?.box.width ?? 0)) > near
            ? `${card.name}: not as wide as its column`
            : "",
        ].filter((fault) => fault !== "");
      })
    );
    const inside = (x: number, y: number) =>
      cards.find(
        ({ box }) =>
          x > box.left + 1 &&
          x < box.right - 1 &&
          y > box.top + 1 &&
          y < box.bottom - 1
      );
    const lineFaults = paths.flatMap((path) => {
      const length = path.getTotalLength();
      const through = Array.from({ length: 39 }, (_, index) =>
        onSheet(path.getPointAtLength((length * (index + 1)) / 40))
      )
        .map(([x, y]) => inside(x, y))
        .find((card) => card !== undefined);
      return through === undefined
        ? []
        : [`a line runs through ${through.name}`];
    });
    const ports = [...root.querySelectorAll<HTMLElement>("[data-port]")];
    return {
      ports: ports.length,
      faults: [...ports.flatMap(portFaults), ...columnFaults, ...lineFaults],
    };
  }, within);

const styles = ["port", "notch", "flush", "tab"] as const;
const steps = [
  "trigger",
  "action",
  "ai",
  "agent",
  "condition",
  "approval",
  "end",
];
const phases = [
  "rest",
  "hover",
  "snapping",
  "connected",
  "carry",
  "over",
  "inserted",
] as const;

/** Runs `each` for every item, one after another, on the one page. */
const inTurn = async <T>(
  items: readonly T[],
  each: (item: T) => Promise<void>
): Promise<void> => {
  for (const item of items) {
    // oxlint-disable-next-line no-await-in-loop -- one hover at a time, on the one page
    await each(item);
  }
};

/** How many ports a canvas shows. */
const portsOf = async (canvas: Locator): Promise<number> => {
  const { ports } = await measure(canvas);
  return ports;
};

for (const style of styles) {
  for (const phase of phases) {
    test(`every ${style} connector stands centred on its card's edge where its line ends, snapping ${phase}`, async ({
      pageOf,
    }) => {
      const { builder } = peopleIn("workflowPorts");
      const page = await pageOf(builder);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        `/workflows/card-lab?r=3&ai=identiteit&cn=${style}&snap=${phase}`
      );
      await inTurn(["reference", "ink"], async (look) => {
        const demo = page.locator(`#${look}-snap [data-snap-stage]`);
        await expect(demo).toHaveAttribute("data-phase", phase);
        expect(await measure(demo), `${look}, snapping ${phase}`).toEqual({
          ports: phase === "inserted" ? 4 : 2,
          faults: [],
        });
        if (phase !== "rest") {
          return;
        }
        const canvas = page.locator(`#${look} [data-step="trigger"]`).first();
        // Seven cards, six lines, two ends each.
        await expect.poll(async () => await portsOf(canvas)).toBe(12);
        await inTurn(steps, async (step) => {
          await page.locator(`#${look} [data-step="${step}"]`).first().hover();
          // Past the port's own growth (Damsko's `ui` duration).
          await page.waitForTimeout(300);
          expect(await measure(canvas), `${look}, ${step} hovered`).toEqual({
            ports: 12,
            faults: [],
          });
        });
      });
    });
  }
}
