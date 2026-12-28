// @vitest-environment happy-dom
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import { durations } from "@grasp-os/ui/lib/tokens.values";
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

import { AnswerLinks } from "../thread/answer-words.tsx";
import { ChatChart } from "./chart.tsx";

// A `chart` block of an answer, as the thread draws the answer: the chart
// it holds, its room while it is being written, and its code when it holds
// none. What a person does with it: draw it another way, read a value, hide
// a series, and copy it.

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

const spending = {
  title: "Spending · Q3",
  type: "donut",
  unit: "€",
  data: [
    { label: "Hosting", value: 250 },
    { label: "Salaries", value: 600 },
    { label: "Travel", value: 150 },
  ],
};

const result = {
  title: "Revenue and expenses",
  type: "line",
  unit: "€",
  series: ["Revenue", "Expenses"],
  data: [
    { label: "Jan", values: [400, 300] },
    { label: "Feb", values: [500, 350] },
    { label: "Mar", values: [600, 320] },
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

/** What is in the table a screen reader reads, its names first. */
const table = (): string[][] =>
  [...document.querySelectorAll("table tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent)
  );

const summary = (): string | undefined =>
  document.querySelector(
    `[id="${document.querySelector("figure")?.getAttribute("aria-describedby") ?? ""}"]`
  )?.textContent;

/** Moves the pointer onto an element, or off it. */
const over = async (
  element: Element | undefined,
  type: "pointerover" | "pointerout"
): Promise<void> => {
  await act(async () => {
    element?.dispatchEvent(new PointerEvent(type, { bubbles: true }));
    await Promise.resolve();
  });
};

const pointer = async (type: string, clientX = 0): Promise<void> => {
  await act(async () => {
    slider().dispatchEvent(new PointerEvent(type, { bubbles: true, clientX }));
    await Promise.resolve();
  });
};

/** Whether each series of `result` shows, by the button of its name. */
const pressed = () =>
  result.series.map((name) => button(name).getAttribute("aria-pressed"));

const paint = () => {
  // Only the PNG reaching the clipboard matters here.
};

const showPicture = async (reduced: boolean): Promise<void> => {
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const preference = media(query);
    if (query.includes("prefers-reduced-motion")) {
      Object.defineProperty(preference, "matches", { value: reduced });
    }
    return preference;
  });
  await shown(fenced({ ...spending, type: "horizontal-bar" }), chart);
  const canvas: {
    getContext: (type: "2d") => object | null;
  } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, "getContext").mockReturnValue({
    beginPath: paint,
    fill: paint,
    fillRect: paint,
    fillText: paint,
    measureText: () => ({ width: 10 }),
    restore: paint,
    roundRect: paint,
    save: paint,
    scale: paint,
    translate: paint,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => {
    done(new Blob(["chart"], { type: "image/png" }));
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
    vi.useRealTimers();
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
    expect(summary()).toBe(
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

  it("stops the copy beat silently when the chart leaves", async () => {
    await showPicture(false);
    vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    vi.useFakeTimers();
    const copy = button("Copy chart");
    await act(async () => {
      copy.click();
      await vi.advanceTimersByTimeAsync(durations.ui - 1);
    });
    expect(copy.getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      root?.render(null);
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(durations.ui);
    expect(
      document.querySelector("[data-ui-sdk-announcer]")?.textContent ?? ""
    ).toBe("");
  });

  it("reports a refused picture immediately and cancels the copy beat", async () => {
    await showPicture(false);
    vi.spyOn(navigator.clipboard, "write").mockRejectedValue(
      new Error("Refused")
    );
    vi.useFakeTimers();
    const copy = button("Copy chart");
    await act(async () => {
      copy.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(copy.dataset.status).toBe("error");
    // Keep the chart mounted. Only the result and announcement should
    // still be held, with nothing scheduled at the end of the spinner beat.
    await vi.advanceTimersByTimeAsync(durations.ui - 1);
    expect(document.querySelector("[data-ui-sdk-announcer]")?.textContent).toBe(
      "Not copied"
    );
    const pending = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(pending);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(copy.dataset.status).toBeUndefined();
  });

  it("copies its values as rows for a spreadsheet, and says so", async () => {
    await shown(fenced(orders), chart);
    await press("Copy data");
    expect(copied).toStrictEqual([
      "Oct 1\t178\nOct 2\t122\nOct 3\t1241.5\nOct 4\t226",
    ]);
    expect(button("Copy data").textContent).toContain("Copied");
  });

  it.each([
    { reduced: false, initial: "loading" },
    { reduced: true, initial: "success" },
  ])(
    "copies the chart immediately and holds the spinner only with motion (reduced = $reduced)",
    async ({ reduced, initial }) => {
      await showPicture(reduced);
      const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
      vi.useFakeTimers();
      const copy = button("Copy chart");
      const status = () =>
        copy.closest<HTMLElement>("[data-status]")?.dataset.status;
      await act(async () => {
        copy.click();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(write).toHaveBeenCalledOnce();
      expect(status()).toBe(initial);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(durations.ui - 1);
      });
      expect(status()).toBe(initial);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(status()).toBe("success");
    }
  );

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

  it("draws the parts of a whole round their sum, each named with its value and share", async () => {
    await shown(fenced(spending), chart);
    expect({
      slices: parts("slice").length,
      middle: parts("middle"),
      named: parts("part"),
      summary: summary(),
      table: table(),
    }).toStrictEqual({
      slices: 3,
      middle: ["€1,000Total"],
      named: ["Hosting€25025.0%", "Salaries€60060.0%", "Travel€15015.0%"],
      summary:
        "Total: €1,000. Largest: €600 (Salaries). Smallest: €150 (Travel).",
      table: [
        ["Label", "Value", "Share"],
        ["Hosting", "€250", "25.0%"],
        ["Salaries", "€600", "60.0%"],
        ["Travel", "€150", "15.0%"],
      ],
    });
  });

  it("reads a part in the ring's middle, from its name and from the keys", async () => {
    await shown(fenced({ ...spending, type: "pie" }), chart);
    const [, salaries] = document.querySelectorAll(
      '[data-slot="chat-chart-part"]'
    );
    await over(salaries, "pointerover");
    const named = parts("middle");
    await over(salaries, "pointerout");
    const left = parts("middle");
    await act(async () => {
      slider().focus();
      await Promise.resolve();
    });
    expect({
      named,
      left,
      keys: parts("middle"),
      said: slider().getAttribute("aria-valuetext"),
    }).toStrictEqual({
      named: ["€600Salaries"],
      left: ["€1,000Total"],
      keys: ["€250Hosting"],
      said: "Hosting: €250 (25.0%)",
    });
  });

  it("turns a ring into a ranking, the largest first, and back", async () => {
    await shown(fenced(spending), chart);
    await press("Ranking");
    const ranking = { rows: parts("ranked"), slices: parts("slice").length };
    await press("Donut");
    expect({ ranking, slices: parts("slice").length }).toStrictEqual({
      ranking: {
        rows: [
          "#1Salaries€60060.0%",
          "#2Hosting€25025.0%",
          "#3Travel€15015.0%",
        ],
        slices: 0,
      },
      slices: 3,
    });
  });

  it("ranks rates and losses without a share, as they make no whole", async () => {
    await shown(
      fenced({
        title: "Margin",
        type: "horizontal-bar",
        unit: "%",
        data: [
          { label: "North", value: 12 },
          { label: "South", value: 31 },
        ],
      }),
      chart
    );
    const rates = { rows: parts("ranked"), summary: summary() };
    await draw(
      fenced({
        title: "Result",
        type: "horizontal-bar",
        unit: "€",
        data: [
          { label: "North", value: -12 },
          { label: "South", value: 31 },
        ],
      }),
      false
    );
    expect({ rates, losses: parts("ranked") }).toStrictEqual({
      rates: {
        rows: ["#1South31%", "#2North12%"],
        summary: "Largest: 31% (South). Smallest: 12% (North).",
      },
      losses: ["#1South€31", "#2North-€12"],
    });
    // A ranking need not make a whole, so it can't be turned into a ring.
    expect(document.querySelector('[aria-label="Chart type"]')).toBeNull();
  });

  it("draws several series with their names, and reads all of a point at once, never summed", async () => {
    await shown(fenced(result), chart);
    await pointer("pointermove", 300);
    const read = part("-tooltip")?.textContent;
    await press("Grouped bars");
    expect({
      read,
      said: slider().getAttribute("aria-valuetext"),
      bars: parts("bar").length,
      lines: parts("line").length,
      summary: summary(),
      table: table(),
    }).toStrictEqual({
      read: "FebRevenue€500Expenses€350",
      said: "Feb: Revenue €500, Expenses €350",
      bars: 6,
      lines: 0,
      summary: "Revenue and Expenses, from Jan to Mar.",
      table: [
        ["Label", "Revenue", "Expenses"],
        ["Jan", "€400", "€300"],
        ["Feb", "€500", "€350"],
        ["Mar", "€600", "€320"],
      ],
    });
  });

  it("sums a point of a stack, and no longer once its bars stand side by side", async () => {
    await shown(fenced({ ...result, type: "stacked-bar" }), chart);
    await pointer("pointermove", 300);
    const stacked = part("-tooltip")?.textContent;
    await press("Grouped bars");
    await pointer("pointermove", 300);
    expect({ stacked, grouped: part("-tooltip")?.textContent }).toStrictEqual({
      stacked: "FebRevenue€500Expenses€350Total€850",
      grouped: "FebRevenue€500Expenses€350",
    });
  });

  it("never sums rates, stacked or round a ring", async () => {
    await shown(fenced({ ...result, type: "stacked-bar", unit: "%" }), chart);
    const said = slider().getAttribute("aria-valuetext");
    await draw(fenced({ ...spending, unit: "%" }), false);
    const middle = parts("middle");
    await over(
      document.querySelector('[data-slot="chat-chart-part"]') ?? undefined,
      "pointerover"
    );
    expect({ said, middle, read: parts("middle") }).toStrictEqual({
      said: "Mar: Revenue 600%, Expenses 320%",
      middle: [""],
      read: ["250%Hosting"],
    });
  });

  it("offers no stack of series written as bars side by side", async () => {
    await shown(fenced({ ...result, type: "grouped-bar" }), chart);
    expect(parts("bar")).toHaveLength(6);
    expect(document.querySelector('[aria-label="Chart type"]')).toBeNull();
  });

  it("hides a series and shows it again, but never the last one", async () => {
    await shown(fenced({ ...result, type: "stacked-bar" }), chart);
    const all = { bars: parts("bar").length, pressed: pressed() };
    await press("Revenue");
    const one = {
      bars: parts("bar").length,
      pressed: pressed(),
      said: slider().getAttribute("aria-valuetext"),
    };
    await press("Expenses");
    const still = { bars: parts("bar").length, pressed: pressed() };
    await press("Revenue");
    expect({ all, one, still, again: parts("bar").length }).toStrictEqual({
      all: { bars: 6, pressed: ["true", "true"] },
      one: {
        bars: 3,
        pressed: ["false", "true"],
        // One value needs no sum.
        said: "Mar: Expenses €320",
      },
      still: { bars: 3, pressed: ["false", "true"] },
      again: 6,
    });
  });

  it.each([
    [
      "parts with their share",
      {
        ...spending,
        data: [
          { label: "=HYPERLINK(1)", value: 1 },
          { label: "Salaries", value: 2 },
        ],
      },
      "'=HYPERLINK(1)\t1\t33.33%\nSalaries\t2\t66.67%",
    ],
    [
      "a ranking in its order",
      { ...spending, type: "horizontal-bar" },
      "Salaries\t600\t60%\nHosting\t250\t25%\nTravel\t150\t15%",
    ],
    [
      "series under their names",
      {
        ...result,
        series: ["+Revenue", "Expenses"],
        data: [
          { label: "@Jan", values: [400.5, 300] },
          { label: "Feb", values: [500, -350] },
        ],
      },
      "Label\t'+Revenue\tExpenses\n'@Jan\t400.5\t300\nFeb\t500\t-350",
    ],
  ])(
    "copies %s for a spreadsheet, no words as a formula",
    async (_name, written, rows) => {
      await shown(fenced(written), chart);
      await press("Copy data");
      expect(copied).toStrictEqual([rows]);
    }
  );

  it("shows that it is being drawn while it is written, never its JSON, then the chart", async () => {
    const whole = fenced(orders);
    await shown(
      `Here it is.\n\n${whole.slice(0, 60)}`,
      '[data-slot="chat-chart-waiting"]',
      true
    );
    const writing = document.body.textContent;
    await shown(
      `Here it is.\n\n${whole}\n\nMore`,
      '[data-slot="chat-chart"]',
      true
    );
    expect(writing).toContain("Drawing chart…");
    expect(writing).not.toContain("title");
    expect(part("-waiting")).toBeNull();
    expect(part("")).not.toBeNull();
  });

  it.each([
    ["isn't JSON", "```chart\n{oops}\n```", "{oops}"],
    ["holds no chart", '```chart\n{"title":"A","data":[]}\n```', '"data"'],
    [
      "names series its points don't have",
      '```chart\n{"title":"A","type":"stacked-bar","series":["B","C"],"data":[{"label":"D","values":[1]},{"label":"E","values":[2]}]}\n```',
      '"series"',
    ],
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
