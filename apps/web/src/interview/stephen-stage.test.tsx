// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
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

import { LanguageStep } from "./language-step.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { StephenStage } from "./stephen-stage.tsx";

// Stephen on his stage: one of him for the whole visit, at the place the
// screen under him marks. happy-dom lays nothing out, so each place stands
// where `places` says, by the words beside it.
//
// The ways it can fail, tried here:
//
// - Another Stephen on every screen, so he starts over in the middle of a move.
// - Left behind: as his place moves, or on one that isn't shown any more.
// - Taken to a card by a finger that only scrolls past it, or not back from one.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const side = 100;
const places = new Map<string, number>();
const placeOf = (element: HTMLElement): number | undefined =>
  places.get(element.parentElement?.textContent ?? "");

let host: HTMLElement;
let root: Root;

/** Does `change` as a person or a screen would, and lets React draw what comes of it. */
const after = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await Promise.resolve();
  });
};

const show = async (screen: ReactNode): Promise<void> => {
  await after(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <StephenStage>{screen}</StephenStage>
      </I18nProvider>
    );
  });
};

/** The one Stephen there is. */
const stephen = (): HTMLElement => {
  const [him, ...others] = host.querySelectorAll<HTMLElement>(
    '[data-slot="agent-orb"]'
  );
  if (him === undefined || others.length > 0) {
    throw new Error(`${others.length + (him ? 1 : 0)} Stephens on the stage`);
  }
  return him;
};

/** Where he stands, from the stage's left. */
const standsAt = (): number => {
  const styled = stephen().parentElement?.getAttribute("style") ?? "";
  return Number(/translate\((?<x>[\d.]+)px/u.exec(styled)?.groups?.x);
};

const Screen = ({ name, children }: { name: string; children?: ReactNode }) => (
  <section>
    <div>
      {name}
      <StephenSpot id={name} step="words" />
    </div>
    {children}
  </section>
);

const card = (name: string): HTMLElement => {
  const found = [...host.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name
  );
  if (found === undefined) {
    throw new Error(`No card says ${name}`);
  }
  return found;
};

/** A pointer comes over the card of `name`, or leaves it; where he stands then. */
const pointed = async (
  name: string,
  type: "pointerover" | "pointerout",
  pointerType: "mouse" | "touch"
): Promise<number> => {
  await after(() => {
    card(name).dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerType })
    );
  });
  return standsAt();
};

describe("Stephen on his stage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // happy-dom rejects a cancelled animation's `finished` unhandled; a browser marks it as handled.
    vi.spyOn(Animation.prototype, "cancel").mockReturnValue();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function width(this: HTMLElement) {
        return placeOf(this) === undefined ? 0 : side;
      }
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function rect(this: HTMLElement) {
        const x = this.tagName === "SPAN" ? placeOf(this) : undefined;
        return x === undefined
          ? new DOMRect(0, 0, 0, 0)
          : new DOMRect(x, 0, side, side);
      }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await after(() => {
      root.unmount();
    });
    host.remove();
    places.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("is the same one on every screen, also on one without a place for him", async () => {
    places.set("Welcome", 40).set("Guide", 300);
    await show(<Screen key="welcome" name="Welcome" />);
    const him = stephen();
    expect(standsAt()).toBe(40);

    await show(<Screen key="guide" name="Guide" />);
    expect(stephen()).toBe(him);
    expect(standsAt()).toBe(300);

    await show(<p>Nothing for him</p>);
    expect(stephen()).toBe(him);
    expect(standsAt()).toBe(300);
  });

  it("stays on his place as it moves", async () => {
    places.set("Guide", 300);
    await show(<Screen name="Guide" />);
    places.set("Guide", 260);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(standsAt()).toBe(260);
  });

  it("waits in the header only while no other place is shown", async () => {
    places.set("Header", 8).set("Guide", 300);
    const header = (
      <div>
        Header
        <StephenSpot fallback id="header" step="aside" />
      </div>
    );
    // It is on the page, but the window has no room to show it.
    await show(<Screen name="Talk">{header}</Screen>);
    expect(standsAt()).toBe(8);
    await show(<Screen name="Guide">{header}</Screen>);
    expect(standsAt()).toBe(300);
  });

  it("comes to the language card a mouse points at, not one a finger scrolls past, and goes home after", async () => {
    // His own place has no words.
    places.set("", 500).set("Deutsch", 200);
    await show(
      <LanguageStep
        onChosen={vi.fn<() => void>()}
        onPicked={vi.fn<() => void>()}
      />
    );
    expect(standsAt()).toBe(500);
    await expect(pointed("Deutsch", "pointerover", "touch")).resolves.toBe(500);
    await expect(pointed("Deutsch", "pointerover", "mouse")).resolves.toBe(200);
    await expect(pointed("Deutsch", "pointerout", "mouse")).resolves.toBe(500);
  });

  it("lands on the card pressed before it takes him on, in its language", async () => {
    places.set("", 500).set("Nederlands", 100);
    const told: string[] = [];
    await show(
      <LanguageStep
        onChosen={() => {
          told.push(`chosen in ${i18n.locale}`);
        }}
        onPicked={() => {
          told.push(`picked in ${i18n.locale}`);
        }}
      />
    );
    await after(() => {
      card("Nederlands").click();
    });
    expect(standsAt()).toBe(100);
    expect(card("Nederlands").getAttribute("aria-current")).toBe("true");
    expect(told).toStrictEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await vi.waitFor(() => {
        if (told.length < 2) {
          throw new Error("The language isn't there yet");
        }
      });
    });
    expect(told).toStrictEqual(["picked in en", "chosen in nl"]);
  });
});
