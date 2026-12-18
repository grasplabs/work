// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { BrainLookPage } from "./brain-look-page.tsx";
import type { Place } from "./reading.ts";

// `/brain-look` as a person uses it: its views, the search, a topic and its
// facts, and the landscape's hills. Its canvas draws nothing here: the
// hills' names over it are the buttons a person presses.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What was put in Grasp's chat, and how often the person left for Home. */
let asked: string[] = [];
let toHome = 0;

let close = async (): Promise<void> => {
  await Promise.resolve();
};

const Page = ({ start }: { start: Place }) => {
  const [place, setPlace] = useState(start);
  return (
    <BrainLookPage
      leave={{
        ask: (question) => {
          asked.push(question);
        },
        home: () => {
          toHome += 1;
        },
        workflows: () => {},
      }}
      onGo={setPlace}
      place={place}
    />
  );
};

const atCompany: Place = { view: "knowledge" };

const open = async (start = atCompany): Promise<void> => {
  const spot = document.createElement("div");
  document.body.append(spot);
  const root = createRoot(spot);
  close = async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    spot.remove();
  };
  await act(async () => {
    root.render(<Page start={start} />);
    await Promise.resolve();
  });
};

const nameOf = (element: Element): string =>
  element.getAttribute("aria-label") ?? element.textContent.trim();

const button = (name: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>('button, [role="tab"]'),
  ].find((each) => nameOf(each).startsWith(name));
  if (found === undefined) {
    throw new Error(`No ${name} to press`);
  }
  return found;
};

const press = async (name: string): Promise<void> => {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
};

const searchLine = (): HTMLInputElement => {
  const line = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search the Brain"]'
  );
  if (line === null) {
    throw new Error("No search on the page");
  }
  return line;
};

const type = async (words: string): Promise<void> => {
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(searchLine(), words);
    searchLine().dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const enter = async (): Promise<void> => {
  await act(async () => {
    searchLine().form?.requestSubmit();
    await Promise.resolve();
  });
};

/** The name of what is open in the tray. */
const opened = (): string | undefined =>
  document.querySelector("h2")?.textContent;

const page = (): string => document.body.textContent;

const results = (): HTMLElement | null =>
  document.querySelector('[aria-label="Search results"]');

describe("the Brain preview", () => {
  beforeEach(() => {
    asked = [];
    toHome = 0;
  });

  afterEach(async () => {
    await close();
  });

  it("opens on the company, with its goals and what Grasp knows", async () => {
    await open();
    expect(opened()).toBe("Company");
    expect(page()).toContain("Company goals");
    expect(page()).toContain("What Grasp knows");
  });

  it("goes through its four views", async () => {
    await open();
    await press("Sources");
    expect(opened()).toBe("Sales mailbox");
    expect(page()).toContain("What Grasp learned from this");
    await press("Skills");
    expect(page()).toContain("Who follows it");
    await press("Landscape");
    expect(button("Pricing & Contracts, 6 facts")).toBeDefined();
  });

  it("switches topics, and says who can read each", async () => {
    await open();
    await press("Sales");
    expect(opened()).toBe("Sales");
    expect(page()).toContain("Team · Sales team");
    await press("You");
    expect(page()).toContain("Personal · Only you");
  });

  it("opens a fact in place, with nothing in it to correct", async () => {
    await open({ view: "knowledge", item: "pricing" });
    const fact = "Discounts over 10% need your approval.";
    expect(button(fact).getAttribute("aria-expanded")).toBe("false");
    await press(fact);
    expect(button(fact).getAttribute("aria-expanded")).toBe("true");
    expect(page()).toContain("the written approval of the commercial director");
    const fields = [
      ...document.querySelectorAll("input, textarea, [contenteditable]"),
    ];
    expect(fields).toStrictEqual([searchLine()]);
    await press("Open source");
    expect(opened()).toBe("Contracts");
  });

  it("asks Grasp about a fact", async () => {
    await open({ view: "knowledge", item: "pricing", fact: "p-ten" });
    await press("Ask about this");
    expect(asked).toStrictEqual([
      "Tell me more about this: Discounts over 10% need your approval.",
    ]);
  });

  it("leaves what sources disagree on to Home", async () => {
    await open({ view: "knowledge", item: "pricing" });
    await press("Resolve on Home");
    expect(toHome).toBe(1);
  });

  it("filters the list as a name is typed, and finds on Enter", async () => {
    await open();
    await type("noord");
    expect(button("Noordkade Customs")).toBeDefined();
    expect(() => button("Engineering")).toThrow("No Engineering");
    expect(results()).toBeNull();
    await enter();
    const names = [...(results()?.querySelectorAll("h3") ?? [])].map(nameOf);
    expect(names.slice(0, 2)).toStrictEqual(["Topics", "Facts"]);
    const last = [...(results()?.querySelectorAll("button") ?? [])].at(-1);
    expect(last?.textContent).toBe("Ask Grasp");
  });

  it("puts Ask Grasp first for a question, then what it found", async () => {
    await open();
    await type("Who signs the Brightwater contract?");
    const [first, ...rest] = results()?.querySelectorAll("button") ?? [];
    expect(first?.textContent).toBe("Ask Grasp");
    expect(rest.map(nameOf).join(" ")).toContain("Femke signs renewals");
    await press("Ask Grasp");
    expect(asked).toStrictEqual(["Who signs the Brightwater contract?"]);
  });

  it("goes from a source to what it taught, opened in its topic", async () => {
    await open({ view: "sources", item: "gmail" });
    const fact = "Four customers asked to keep their 2026 price this week.";
    await press(fact);
    expect(opened()).toBe("Pricing & Contracts");
    expect(button(fact).getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a hill of the landscape beside it, and then in Knowledge", async () => {
    await open({ view: "landscape" });
    await press("Noordkade Customs, 4 facts");
    expect(opened()).toBe("Noordkade Customs");
    await press("Close Noordkade Customs");
    expect(opened()).toBeUndefined();
    await press("Noordkade Customs, 4 facts");
    await press("Open in Knowledge");
    expect(opened()).toBe("Noordkade Customs");
    expect(button("Knowledge").getAttribute("aria-selected")).toBe("true");
  });
});
