// @vitest-environment happy-dom
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { AnswerLinks } from "./answer-words.tsx";
import { ChatChart } from "./chat-chart.tsx";

// A `chart` block of an answer, as the thread draws the answer: the chart
// it holds, its room while it is being written, and its code when it holds
// none. What a person does with it: turn it into bars, read a value, and
// copy it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let copied: string[] = [];

/** Lets the page's work run. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const draw = async (text: string, streaming: boolean): Promise<void> => {
  await act(async () => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <AnswerLinks>
          <Message>
            <MessageContent>
              <MessageResponse streaming={streaming}>{text}</MessageResponse>
            </MessageContent>
          </Message>
        </AnswerLinks>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  await settled();
};

const part = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-slot="chat-chart${name}"]`);

const parts = (name: string): string[] =>
  [...document.querySelectorAll(`[data-slot="chat-chart-${name}"]`)].map(
    (element) => element.textContent
  );

/** An answer, `text`, once Markdown has drawn what `ready` looks for. */
const shown = async (
  text: string,
  ready: string,
  streaming = false
): Promise<void> => {
  await draw(text, streaming);
  // Markdown is fetched once an answer is drawn; until then, plain words.
  await vi.waitFor(() => {
    expect(document.querySelector(ready)).not.toBeNull();
  });
  await settled();
};

const chart = '[data-slot="chat-chart"]';

const orders = {
  title: "Daily orders · October",
  headline: "786 orders",
  unit: "orders",
  caption: "Orders peaked on the third day.",
  data: [
    { label: "Oct 1", value: 178 },
    { label: "Oct 2", value: 122 },
    { label: "Oct 3", value: 1241.5 },
    { label: "Oct 4", value: 226 },
  ],
};

const fenced = (value: unknown): string =>
  `\`\`\`chart\n${JSON.stringify(value)}\n\`\`\``;

/** What the plot draws now. */
const drawn = () => ({
  bars: parts("bar").length,
  lines: parts("line").length,
  labels: parts("label"),
});

const button = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      element.textContent.includes(name)
  );
  if (found === undefined) {
    throw new Error(`No button "${name}"`);
  }
  return found;
};

const press = async (name: string): Promise<void> => {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
  await settled();
};

/** The plot's slider, which takes the pointer and the keys. */
const slider = (): HTMLInputElement => {
  const found = document.querySelector<HTMLInputElement>('input[type="range"]');
  if (found === null) {
    throw new Error("No slider over the plot");
  }
  return found;
};

const pointer = async (type: string, clientX = 0): Promise<void> => {
  await act(async () => {
    slider().dispatchEvent(new PointerEvent(type, { bubbles: true, clientX }));
    await Promise.resolve();
  });
};

describe(ChatChart, () => {
  beforeEach(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(
      async (text) => {
        copied.push(text);
        await Promise.resolve();
      }
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    copied = [];
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("draws a chart block in its place in the answer, as an area", async () => {
    await shown(`Before.\n\n${fenced(orders)}\n\nAfter.`, chart);

    expect(
      document.querySelector('[data-slot="message-response"]')?.textContent
    ).toMatch(/^Before\..*After\.$/su);
    expect(document.querySelector("figure")?.getAttribute("aria-label")).toBe(
      "Daily orders · October"
    );
    expect({
      title: parts("title"),
      headline: parts("headline"),
      caption: parts("caption"),
      ticks: parts("tick"),
      // The highest and the lowest alone.
      labels: parts("label"),
      lines: parts("line").length,
      bars: parts("bar").length,
      code: document.querySelector('[data-slot="code-block"]'),
    }).toStrictEqual({
      title: ["Daily orders · October"],
      headline: ["786 orders"],
      caption: ["Orders peaked on the third day."],
      ticks: ["Oct 1", "Oct 3", "Oct 4"],
      labels: ["1,241.5", "122"],
      lines: 1,
      bars: 0,
      code: null,
    });
  });

  it("says the chart to a screen reader: what stands out, and every value", async () => {
    await shown(fenced({ ...orders, unit: "€", headline: undefined }), chart);
    const figure = document.querySelector("figure");
    const summary = document.querySelector(
      `[id="${figure?.getAttribute("aria-describedby") ?? ""}"]`
    );
    expect(summary?.textContent).toBe(
      "From €178 (Oct 1) to €226 (Oct 4). Highest: €1,241.5 (Oct 3). Lowest: €122 (Oct 2)."
    );
    expect(
      [...document.querySelectorAll("tbody tr")].map((row) =>
        [...row.children].map((cell) => cell.textContent)
      )
    ).toStrictEqual([
      ["Oct 1", "€178"],
      ["Oct 2", "€122"],
      ["Oct 3", "€1,241.5"],
      ["Oct 4", "€226"],
    ]);
  });

  it("turns into bars and back, and stays as it is when its own kind is pressed", async () => {
    await shown(fenced(orders), chart);
    await press("Bars");
    const bars = drawn();
    await press("Bars");
    const still = drawn();
    await press("Area");
    expect({ bars, still, area: drawn() }).toStrictEqual({
      bars: { bars: 4, lines: 0, labels: ["1,241.5"] },
      still: bars,
      area: { bars: 0, lines: 1, labels: ["1,241.5", "122"] },
    });
  });

  it("starts as bars when the block says so, and writes no value on equal ones", async () => {
    await shown(
      fenced({
        title: "Seats",
        type: "bar",
        data: [
          { label: "A", value: 3 },
          { label: "B", value: 3 },
        ],
      }),
      chart
    );
    expect(parts("bar")).toHaveLength(2);
    expect(parts("label")).toStrictEqual([]);
  });

  it("reads the value under the pointer, until it leaves", async () => {
    await shown(fenced(orders), chart);
    const before = part("-tooltip");
    await pointer("pointermove", 190);
    const read = {
      tooltip: part("-tooltip")?.textContent,
      crosshair: part("-crosshair") !== null,
      point: part("-point") !== null,
    };
    await pointer("pointerout");
    expect({ before, read, after: part("-tooltip") }).toStrictEqual({
      before: null,
      read: {
        tooltip: "Oct 2122 orders",
        crosshair: true,
        point: true,
      },
      after: null,
    });
  });

  it("reads each value with the keys, and puts the reading away on Escape", async () => {
    await shown(fenced(orders), chart);
    await act(async () => {
      slider().focus();
      await Promise.resolve();
    });
    const first = slider().getAttribute("aria-valuetext");
    await act(async () => {
      // As the arrow key moves the browser's own slider.
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(slider(), "2");
      slider().dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    const moved = {
      said: slider().getAttribute("aria-valuetext"),
      tooltip: part("-tooltip")?.textContent,
    };
    await act(async () => {
      slider().dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
      await Promise.resolve();
    });
    expect({ first, moved, after: part("-tooltip") }).toStrictEqual({
      first: "Oct 4: 226 orders",
      moved: {
        said: "Oct 3: 1,241.5 orders",
        tooltip: "Oct 31,241.5 orders",
      },
      after: null,
    });
  });

  it("copies its values as rows for a spreadsheet, and says so", async () => {
    await shown(fenced(orders), chart);
    await press("Copy data");
    expect(copied).toStrictEqual([
      "Oct 1\t178\nOct 2\t122\nOct 3\t1241.5\nOct 4\t226",
    ]);
    expect(button("Copy data").textContent).toContain("Copied");
  });

  it("says so when the browser can't copy it as a picture, and stays", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await shown(fenced(orders), chart);
    await press("Copy chart");
    await vi.waitFor(() => {
      expect(
        button("Copy chart").closest<HTMLElement>("[data-status]")?.dataset
          .status
      ).toBe("error");
    });
    expect(part("")).not.toBeNull();
  });

  it("shows that it is being drawn while it is written, never its JSON, then the chart", async () => {
    const whole = fenced(orders);
    await shown(
      `Here it is.\n\n${whole.slice(0, 60)}`,
      '[data-slot="chat-chart-waiting"]',
      true
    );
    const writing = document.body.textContent;
    await draw(`Here it is.\n\n${whole}\n\nMore`, true);
    expect(writing).toContain("Drawing chart…");
    expect(writing).not.toContain("title");
    expect(part("-waiting")).toBeNull();
    expect(part("")).not.toBeNull();
  });

  it.each([
    ["isn't JSON", "```chart\n{oops}\n```", "{oops}"],
    ["holds no chart", '```chart\n{"title":"A","data":[]}\n```', '"data"'],
    ["is of another language", '```json\n{"title":"A"}\n```', '"title"'],
    ["the answer stopped in", '```chart\n{"title":"Half', "Half"],
  ])("leaves a block that %s as its code", async (_name, text, code) => {
    await shown(text, '[data-slot="code-block"]');
    expect(
      document.querySelector('[data-slot="code-block"]')?.textContent
    ).toContain(code);
    expect(part("")).toBeNull();
    expect(part("-waiting")).toBeNull();
  });
});
