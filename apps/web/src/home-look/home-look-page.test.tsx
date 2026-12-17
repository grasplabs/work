// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { HomeLookPage } from "./home-look-page.tsx";

// Rewriting a reply on `/home-look` as a person does it: the ways ready to
// press, the line to say how in their place, and the way back from it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let close = async (): Promise<void> => {
  await Promise.resolve();
};

const strip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    '[data-rewriting] [role="toolbar"]'
  );
  if (found === null) {
    throw new Error("No strip under the reply");
  }
  return found;
};

const nameOf = (button: HTMLButtonElement): string =>
  button.getAttribute("aria-label") ?? button.textContent.trim();

const buttons = (): string[] =>
  [...strip().querySelectorAll("button")].map(nameOf);

const press = async (name: string): Promise<void> => {
  const button = [...strip().querySelectorAll("button")].find(
    (each) => nameOf(each) === name
  );
  if (button === undefined) {
    throw new Error(`No ${name} to press`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

const line = (): HTMLInputElement | null => strip().querySelector("input");

const type = async (words: string): Promise<void> => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(line(), words);
    line()?.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const escape = async (): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
};

const reply = (): string =>
  document.querySelector<HTMLTextAreaElement>("[data-rewriting] textarea")
    ?.value ?? "";

const ways = ["Shorter", "Warmer", "More direct", "Formal", "Other"];

describe("the rewrite strip", () => {
  beforeEach(async () => {
    const place = document.createElement("div");
    document.body.append(place);
    const root = createRoot(place);
    close = async () => {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      place.remove();
    };
    await act(async () => {
      root.render(
        <HomeLookPage
          chosen="pieter"
          name="Ruben"
          onItem={() => {
            // It stays on this mail.
          }}
        />
      );
      await Promise.resolve();
    });
  });

  afterEach(async () => {
    await close();
  });

  it("offers the ways alone, and Other as a line in their place", async () => {
    await press("Rewrite");
    expect(buttons()).toStrictEqual([...ways, "Close rewrite"]);
    expect(line()).toBeNull();

    await press("Other");
    expect(buttons()).toStrictEqual(["Rewrite", "Back to the options"]);
    expect(document.activeElement).toBe(line());
  });

  it("goes back from the line with Escape, and then away", async () => {
    await press("Rewrite");
    await press("Other");
    await escape();
    expect(buttons()).toStrictEqual([...ways, "Close rewrite"]);

    await escape();
    expect(buttons()).toContain("Rewrite");
    expect(buttons()).not.toContain("Other");
  });

  it("rewrites as typed, and comes back to the ways with Undo", async () => {
    const before = reply();
    await press("Rewrite");
    await press("Other");
    await type("longer");
    await press("Rewrite");
    expect(reply().length).toBeGreaterThan(before.length);
    expect(buttons()).toStrictEqual([...ways, "Undo rewrite", "Close rewrite"]);

    await press("Undo rewrite");
    expect(reply()).toBe(before);
  });

  it("keeps the line and says what works when it can't do what was typed", async () => {
    const before = reply();
    await press("Rewrite");
    await press("Other");
    await type("translate to French");
    await press("Rewrite");
    expect(reply()).toBe(before);
    expect(line()?.value).toBe("translate to French");
    expect(strip().querySelector("output")?.textContent).toBe(
      "In this preview, try shorter, longer, warmer, more direct, formal, or “change … to …”."
    );
  });
});
