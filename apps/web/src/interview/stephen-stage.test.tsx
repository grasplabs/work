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
import { playLetter } from "./letter.ts";
import { standing } from "./stephen-moves.ts";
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
// - Leaving the answer hidden when a letter sheet cannot load.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let side = 100;
const places = new Map<string, number>();
let top = 220;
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

/** What stands with him over the language cards, by which his place there is known. */
const intro = "Pick your languageA spoken interview about your work";

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const position = (element: HTMLElement) => {
  const match = /translate\((?<x>[-.\d]+)px, (?<y>[-.\d]+)px/u.exec(
    element.style.transform
  );
  return { x: Number(match?.groups?.x), y: Number(match?.groups?.y) };
};

const picture = () => {
  const body = stephen().parentElement;
  const shade = body?.previousElementSibling;
  if (!(body && shade instanceof HTMLElement)) {
    throw new Error("Stephen and his shadow need a stage");
  }
  return {
    body: position(body),
    shadow: position(shade),
    opacity: Number(shade.style.opacity),
    transform: body.style.transform,
  };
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
  await advance(700);
  return picture().body.x;
};

describe("Stephen on his stage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
          : new DOMRect(x, top, side, side);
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
    side = 100;
    top = 220;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    { sheet: "open", complete: true, width: 0 },
    { sheet: "tumble", complete: true, width: 0 },
  ])(
    "keeps the answer available when $sheet has width $width and complete=$complete",
    ({ sheet, complete, width }) => {
      const canvas = document.createElement("canvas");
      Reflect.set(canvas, "getContext", () => ({}));
      const box = document.createElement("div");
      host.append(box);
      const sheets = { open: new Image(), tumble: new Image() };
      for (const [name, image] of Object.entries(sheets)) {
        Object.defineProperties(image, {
          naturalWidth: { value: name === sheet ? width : 5760 },
          complete: { value: name === sheet ? complete : true },
        });
      }
      expect(playLetter(canvas, box, sheets, [])).toBeNull();
      expect(box.style.visibility).toBe("");
    }
  );

  it("holds the composer for a pending sheet and restores it if the download stalls", () => {
    const canvas = document.createElement("canvas");
    Reflect.set(canvas, "getContext", () => ({}));
    const box = document.createElement("div");
    host.append(box);
    const pending = new Image();
    Object.defineProperty(pending, "complete", { value: false });
    const take = playLetter(
      canvas,
      box,
      { open: pending, tumble: pending },
      []
    );
    const pose = standing({
      id: "guide",
      rect: new DOMRect(0, 0, 100, 100),
      size: 100,
    });
    expect(take?.paint(0, pose, { x: 0, y: 0 })).toBeTruthy();
    expect(box.style.visibility).toBe("hidden");
    expect(take?.paint(3000, pose, { x: 0, y: 0 })).toBeFalsy();
    expect(box.style.visibility).toBe("");
  });

  it("is the same one on every screen, also on one without a place for him", async () => {
    places.set("Welcome", 40).set("Guide", 300);
    await show(<Screen key="welcome" name="Welcome" />);
    const him = stephen();
    expect(picture().body.x).toBe(40);

    await show(<Screen key="guide" name="Guide" />);
    expect(stephen()).toBe(him);
    await advance(700);
    expect(picture().body.x).toBe(300);

    await show(<p>Nothing for him</p>);
    expect(stephen()).toBe(him);
    expect(picture().body.x).toBe(300);
  });

  it("stands in a place larger than any before it, at any part of a pixel", async () => {
    side = 662.4;
    places.set("Welcome", 40);
    await show(<Screen name="Welcome" />);
    expect(picture().body.x).toBeCloseTo(40);
  });

  it("springs off the surface, turns in mid-air from the displayed frame and settles on the newest spot", async () => {
    places.set("Welcome", 40).set("Guide", 440).set("Thanks", 10);
    await show(<Screen name="Welcome" />);
    const start = picture();
    await show(<Screen name="Guide" />);
    await advance(176);
    const high = picture();
    expect(high.body.y).toBeLessThan(180);
    expect(start.opacity).toBe(1);
    expect(high.opacity).toBe(0);
    await show(<Screen name="Thanks" />);
    expect(picture()).toStrictEqual(high);
    await advance(96);
    expect(picture().body.x).toBeLessThan(high.body.x);
  });

  it("casts a shadow only where he leaves and where he lands, never on the way", async () => {
    places.set("Guide", 440).set("Thanks", 10);
    await show(<Screen name="Guide" />);
    const left = picture().shadow;
    // A card a row higher up: the way there crosses what is written between them.
    top = 60;
    await show(<Screen name="Thanks" />);
    const frames: ReturnType<typeof picture>[] = [];
    await after(() => {
      for (let frame = 0; frame < 45; frame += 1) {
        vi.advanceTimersToNextFrame();
        frames.push(picture());
      }
    });
    const landed = picture();
    expect(landed.opacity).toBe(1);
    expect(landed.shadow).not.toStrictEqual(left);
    const cast = frames.filter(({ opacity }) => opacity > 0);
    expect(cast.length).toBeLessThan(frames.length);
    expect(
      cast.filter(
        ({ shadow: { x, y } }) =>
          !(x === left.x && y === left.y) &&
          !(x === landed.shadow.x && y === landed.shadow.y)
      )
    ).toStrictEqual([]);
  });

  it("lands on a moving surface within the original answer and rebounds in place", async () => {
    places.set("Guide", 440).set("Thanks", 10);
    await show(<Screen name="Guide" />);
    const canvas = stephen().querySelector("canvas");
    const start = picture();
    await show(<Screen name="Thanks" />);
    await advance(64);
    places.set("Thanks", 32);
    await advance(300);
    const contact = picture();
    expect(contact.body).toStrictEqual({ x: 32, y: 220 });
    expect(contact).toMatchObject({
      shadow: { y: start.shadow.y },
      opacity: 1,
    });
    await advance(120);
    expect(picture().transform).not.toBe(contact.transform);
    expect(picture().body).toStrictEqual(contact.body);
    expect(stephen().querySelector("canvas")).toBe(canvas);
  });

  it("keeps the top of a redirected leap inside a short viewport", async () => {
    top = 56;
    places.set("Welcome", 10).set("Guide", 440).set("Thanks", 20);
    await show(<Screen name="Welcome" />);
    await show(<Screen name="Guide" />);
    await advance(176);
    const apex = picture();
    expect(apex.body.y).toBeLessThan(top);
    await show(<Screen name="Thanks" />);
    const heights: number[] = [];
    await after(() => {
      for (let frame = 0; frame < 34; frame += 1) {
        vi.advanceTimersToNextFrame();
        heights.push(picture().body.y);
      }
    });
    expect(Math.min(...heights)).toBeGreaterThan(0);
    expect(picture().body).toStrictEqual({ x: 20, y: top });
  });

  it("takes his time off the welcome's edge, and stays put where the next screen has him in the same place", async () => {
    places.set("welcome", 300).set("guide", 100).set("talk", 100);
    await show(<Screen name="welcome" />);
    await show(<Screen name="guide" />);
    await advance(160);
    // Sunk, and not gone anywhere yet.
    expect(picture().body.x).toBe(300);
    await advance(440);
    const aloft = picture();
    expect(aloft.body.x).toBeGreaterThan(100);
    expect(aloft.opacity).toBe(0);
    await advance(600);
    const landed = picture();
    expect(landed.body).toStrictEqual({ x: 100, y: 220 });
    await show(<Screen name="talk" />);
    await advance(160);
    expect(picture()).toStrictEqual(landed);
  });

  it("turns where the summary had him, then jumps to his thanks", async () => {
    places.set("summary", 100).set("thanks", 300);
    await show(<Screen name="summary" />);
    await show(<Screen name="thanks" />);
    await advance(1000);
    expect(picture().body.x).toBe(100);
    await advance(500);
    expect(picture().body.y).toBeLessThan(170);
    await advance(700);
    expect(picture().body).toStrictEqual({ x: 300, y: 220 });
    expect(picture().opacity).toBe(1);
  });

  it("places him and the shadow immediately under reduced motion", async () => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    Object.defineProperty(reduce, "matches", { value: true });
    vi.spyOn(window, "matchMedia").mockReturnValue(reduce);
    places.set("welcome", 40).set("guide", 300);
    await show(
      <div>
        welcome
        <StephenSpot id="welcome" step="welcome" />
      </div>
    );
    expect(picture().body).toStrictEqual({ x: 40, y: 220 });
    await show(
      <div>
        guide
        <StephenSpot id="guide" step="guide" />
      </div>
    );
    const arrived = picture();
    expect(arrived.body).toStrictEqual({ x: 300, y: 220 });
    expect(arrived.opacity).toBe(1);
    await advance(128);
    expect(picture()).toStrictEqual(arrived);
  });

  it("stays on his place as it moves", async () => {
    places.set("Guide", 300);
    await show(<Screen name="Guide" />);
    const before = picture();
    places.delete("Guide");
    await advance(32);
    expect(picture()).toStrictEqual(before);
    places.set("Guide", 260);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(picture().body).toStrictEqual({ x: 260, y: 220 });
    expect(picture().opacity).toBe(1);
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
    expect(picture().body.x).toBe(8);
    await show(<Screen name="Guide">{header}</Screen>);
    await advance(700);
    expect(picture().body.x).toBe(300);
  });

  it("stays centered above the language heading while hovering cards", async () => {
    places.set(intro, 500).set("Deutsch", 200);
    await show(
      <LanguageStep
        onChosen={vi.fn<() => void>()}
        onPicked={vi.fn<() => void>()}
      />
    );
    expect(picture().body.x).toBe(500);
    await expect(pointed("Deutsch", "pointerover", "touch")).resolves.toBe(500);
    await expect(pointed("Deutsch", "pointerover", "mouse")).resolves.toBe(500);
    await expect(pointed("Deutsch", "pointerout", "mouse")).resolves.toBe(500);
  });

  it("switches language and advances when a card is pressed", async () => {
    places.set(intro, 500).set("Nederlands", 100);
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
    expect(card("Nederlands").getAttribute("aria-current")).toBe("true");

    await act(async () => {
      await vi.waitFor(() => {
        if (told.length < 2) {
          throw new Error("The language isn't there yet");
        }
      });
    });
    expect(told).toStrictEqual(["picked in en", "chosen in nl"]);
  });
});
