// @vitest-environment happy-dom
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

import { localeNames } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { LanguageStep } from "./language-step.tsx";

// The flags on the language cards, as they are drawn: cloth in its folds,
// still, and in the wind only under the pointer or the keyboard's focus.
// happy-dom draws nothing, so each canvas here keeps the pixels it is given:
// what a person would see across the middle of the flag.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const wide = 108;
const high = 95;

/** The light across the middle of what each canvas shows. */
let shown: Map<HTMLCanvasElement, string>;
let host: HTMLElement;
let root: Root;

const pixels = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8ClampedArray(width * height * 4).fill(200),
});

const nothing = (): void => {
  // The painting itself: the paper stays an even grey.
};

/** An even grey paper, and a canvas that keeps what is put on it. */
const paper = (canvas: HTMLCanvasElement): object => ({
  beginPath: nothing,
  clip: nothing,
  closePath: nothing,
  fillRect: nothing,
  lineTo: nothing,
  moveTo: nothing,
  restore: nothing,
  save: nothing,
  setTransform: nothing,
  stroke: nothing,
  createImageData: pixels,
  getImageData: (_x: number, _y: number, width: number, height: number) =>
    pixels(width, height),
  putImageData: ({ data, width, height }: ReturnType<typeof pixels>) => {
    const row = Math.floor(height / 2) * width * 4;
    const across: number[] = [];
    for (let at = row; at < row + width * 4; at += 4) {
      // Nothing is seen of a point off the cloth.
      across.push(data[at + 3] === 0 ? 0 : (data[at] ?? 0));
    }
    shown.set(canvas, across.join(" "));
  },
});

const card = (locale: Locale): HTMLButtonElement => {
  const found = [...host.querySelectorAll("button")].find(
    ({ textContent }) => textContent === localeNames[locale]
  );
  if (found === undefined) {
    throw new Error(`No card for ${locale}`);
  }
  return found;
};

const flag = (locale: Locale): string => {
  const canvas = card(locale).querySelector("canvas");
  const across = canvas === null ? undefined : shown.get(canvas);
  if (across === undefined) {
    throw new Error(`No flag drawn for ${locale}`);
  }
  return across;
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const point = async (
  locale: Locale,
  type: "pointerover" | "pointerout"
): Promise<void> => {
  await act(async () => {
    card(locale).dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerType: "mouse" })
    );
    await Promise.resolve();
  });
};

const show = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <LanguageStep
          onChosen={vi.fn<() => void>()}
          onPicked={vi.fn<() => void>()}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

describe("a flag on a language card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    shown = new Map();
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        readonly #heard: ResizeObserverCallback;
        disconnect = nothing;
        unobserve = nothing;
        constructor(heard: ResizeObserverCallback) {
          this.#heard = heard;
        }
        observe() {
          this.#heard([], this);
        }
      }
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(wide);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      high
    );
    const canvas: {
      getContext: (type: "2d") => object | null;
    } = HTMLCanvasElement.prototype;
    vi.spyOn(canvas, "getContext").mockImplementation(function context(
      this: unknown
    ) {
      return this instanceof HTMLCanvasElement ? paper(this) : null;
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("holds its folds, quite still, until it is pointed at", async () => {
    await show();
    const pose = flag("de");
    // Light and shade on an even grey: folds, not a flat picture.
    expect(new Set(pose.split(" ")).size).toBeGreaterThan(20);
    await advance(500);
    expect(flag("de")).toBe(pose);
  });

  it("waves under the pointer alone, then settles into the folds it had", async () => {
    await show();
    const pose = flag("de");
    await point("de", "pointerover");
    await advance(300);
    const early = flag("de");
    await advance(300);
    expect(new Set([pose, early, flag("de")]).size).toBe(3);
    expect(flag("nl")).toBe(pose);

    await point("de", "pointerout");
    await advance(100);
    expect(flag("de")).not.toBe(pose);
    await advance(3000);
    expect(flag("de")).toBe(pose);
  });

  it("stays still on the card that is pressed", async () => {
    await show();
    const pose = flag("en");
    await act(async () => {
      card("en").click();
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(card("en").getAttribute("aria-current")).toBe("true");
    expect(flag("en")).toBe(pose);
  });

  it("holds its folds under the pointer too where motion is reduced", async () => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    Object.defineProperty(reduce, "matches", { value: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(reduce);
    await show();
    const pose = flag("fr");
    await point("fr", "pointerover");
    await advance(500);
    expect(flag("fr")).toBe(pose);
  });
});
