// @vitest-environment happy-dom
import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { Transcript } from "./transcript.tsx";

// The transcript, on screen all the while they talk: what they said is
// theirs to put right or take out there, and nobody else's.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const lines: InterviewLine[] = [
  { from: "stephen", text: "What starts one?" },
  { from: "person", text: "A tiket." },
  { from: "stephen", text: "And then?" },
];

let root: Root;

/** The transcript of lines kept as the page keeps them. */
const Kept = () => {
  const [kept, setKept] = useState(lines);
  const change = (at: number, to: Partial<InterviewLine>) => {
    setKept(
      kept.map((line, place) => (place === at ? { ...line, ...to } : line))
    );
  };
  return (
    <Transcript
      lines={kept}
      onEdit={(at, text) => {
        change(at, { text });
      }}
      onRemove={(at) => {
        change(at, { text: "", removed: true });
      }}
    />
  );
};

const shown = (): string =>
  document.querySelector("aside")?.textContent ?? "no transcript";

/** What has the keyboard, by its name. */
const focused = () => document.activeElement?.getAttribute("aria-label");

const press = async (name: string): Promise<void> => {
  await act(async () => {
    const button = [...document.querySelectorAll("button")].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
    );
    if (button === undefined) {
      throw new Error(`Nothing to press says ${name}`);
    }
    button.click();
    await Promise.resolve();
  });
};

/** Types `words` in their open line, then presses `key`; `composing`, as an input method does to take a word. */
const write = async (
  words: string,
  key: string,
  composing = false
): Promise<void> => {
  const field = document.querySelector<HTMLTextAreaElement>("aside textarea");
  if (field === null) {
    throw new Error("No line is open");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        isComposing: composing,
      })
    );
    await Promise.resolve();
  });
};

describe("the transcript", () => {
  beforeEach(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Kept />
        </I18nProvider>
      );
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.replaceChildren();
  });

  it("pairs the quiet interviewer label with the start bubble and puts the answer at the other end", () => {
    const first = document.querySelector('[data-line-from="stephen"]');
    expect(first?.textContent).toContain("Stephen");
    expect(first?.querySelector('[data-align="start"]')?.textContent).toBe(
      "What starts one?"
    );
    expect(
      document.querySelector('[data-line-from="person"] [data-align="end"]')
        ?.textContent
    ).toBe("A tiket.");
  });

  it("puts their own line right with Enter, and leaves it as it was with Escape", async () => {
    await press("Edit your message: A tiket.");
    await write("Something else.", "Escape");
    expect(shown()).toContain("A tiket.");
    await press("Edit your message: A tiket.");
    await write("A ticket.", "Enter");
    expect(shown()).toContain("A ticket.");
    expect(shown()).not.toContain("A tiket.");
  });

  it("hands the focus back to its edit button, and takes no word an input method is still writing", async () => {
    await press("Edit your message: A tiket.");
    await write("Something else.", "Escape");
    expect(focused()).toBe("Edit your message: A tiket.");
    await press("Edit your message: A tiket.");
    await write("A ticket.", "Enter", true);
    expect(focused()).toBe("Your message");
    await write("A ticket.", "Enter");
    expect(focused()).toBe("Edit your message: A ticket.");
  });

  it("takes a line out once they confirm it, the others as they were", async () => {
    await press("Remove your message: A tiket.");
    expect(shown()).toContain("A tiket.");
    await press("Remove");
    expect(shown()).not.toContain("A tiket.");
    expect(shown()).toContain("What starts one?");
    expect(shown()).toContain("Removed.");
    expect(shown()).toContain("And then?");
  });
});
