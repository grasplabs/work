// @vitest-environment happy-dom
import { Combobox } from "@grasp-os/ui/components/combobox";
import type { ComboboxItems } from "@grasp-os/ui/components/combobox";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ShareAccess } from "./share-access.tsx";

// Who an App can be shared with, in an organization of a thousand people:
// the list draws the rows in reach and holds the others' room, and the
// keyboard, the words typed and a choice reach every one of them, as they
// do in a short list.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What waits to come into view: nothing is laid out here, so a test says when. */
const waiting = new Map<Element, () => void>();
class InView {
  readonly #watched = new Set<Element>();
  readonly #told: IntersectionObserverCallback;
  constructor(told: IntersectionObserverCallback) {
    this.#told = told;
  }
  observe(target: Element): void {
    this.#watched.add(target);
    waiting.set(target, () => {
      // Far away as it was first looked at, near a moment later: both heard at once.
      const seen = [false, true].map((isIntersecting) => ({ isIntersecting }));
      Reflect.apply(this.#told, undefined, [seen, this]);
    });
  }
  disconnect(): void {
    for (const target of this.#watched) {
      waiting.delete(target);
    }
  }
}

const candidates = Array.from({ length: 1000 }, (_, index) => ({
  id: `person-${index}`,
  name: `Person ${index}`,
  kind: "person" as const,
}));

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The add row over nobody yet, one of the people there having access already. */
const shown = () => {
  const onAdd = vi.fn<(ids: string[], level: string) => void>();
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <ShareAccess
          candidates={candidates}
          failedLabel="Not added"
          levels={[{ value: "use", label: "Can use" }]}
          listLabel="Shared with"
          members={[
            {
              id: "person-998",
              name: "Person 998",
              kind: "person",
              level: "use",
            },
          ]}
          onAdd={onAdd}
          onLevelChange={() => {
            // Nobody's level changes here.
          }}
          onRemove={() => {
            // Nobody is taken away here.
          }}
        />
      </I18nProvider>
    );
  });
  return onAdd;
};

const field = (): HTMLInputElement => {
  const box = document.querySelector<HTMLInputElement>("[role=combobox]");
  if (box === null) {
    throw new TypeError("No picker");
  }
  return box;
};

const press = async (key: string, times = 1): Promise<void> => {
  for (let time = 0; time < times; time += 1) {
    act(() => {
      field().focus();
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      );
    });
  }
  await settled();
};

const type = async (words: string): Promise<void> => {
  act(() => {
    // As the browser sets it: React hears a change only past its own setter.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field(), words);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settled();
};

/** A row's name, without the initials of its face. */
const nameOf = (row: Element | null): string =>
  /Person \d+/u.exec(row?.textContent ?? "")?.[0] ?? "none";

const rows = () => [...document.querySelectorAll("[role=option]")];

/** The highlighted row as the field points a screen reader at it: its name, and its place of how many. */
const active = (): string => {
  const row = document.querySelector(
    `[id="${field().getAttribute("aria-activedescendant") ?? ""}"]`
  );
  const place = ["aria-posinset", "aria-setsize"].map((name) =>
    row?.getAttribute(name)
  );
  return `${nameOf(row)}, ${place.join(" of ")}`;
};

describe("who can be added, of a thousand people", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    waiting.clear();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("is walked with the arrows both ways, past either end, without drawing everyone", async () => {
    vi.stubGlobal("IntersectionObserver", InView);
    shown();
    await press("ArrowDown");
    const seen = [active()];
    await press("ArrowUp");
    seen.push(active());
    // Over the one who has access already.
    await press("ArrowUp");
    seen.push(active());
    await press("ArrowDown", 2);
    seen.push(active());
    await press("ArrowDown", 120);
    seen.push(active());
    await press("PageDown", 3);
    seen.push(active());

    expect(seen).toStrictEqual([
      "Person 0, 1 of 1000",
      "Person 999, 1000 of 1000",
      "Person 997, 998 of 1000",
      "Person 0, 1 of 1000",
      "Person 120, 121 of 1000",
      "Person 150, 151 of 1000",
    ]);
    expect(rows().length).toBeLessThan(400);
  });

  it("adds whoever was chosen, by the arrows or by their name, and marks them in the list", async () => {
    vi.stubGlobal("IntersectionObserver", InView);
    const onAdd = shown();
    await press("ArrowDown");
    await press("ArrowUp");
    await press("Enter");
    await type("Person 70");
    const found = rows().map(nameOf);
    await press("ArrowDown", 3);
    await press("Enter");
    const marked = rows()
      .filter((row) => row.getAttribute("aria-selected") === "true")
      .map(nameOf);
    act(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent.trim() === "Add")
        ?.click();
    });
    await settled();

    expect({ found, marked, added: onAdd.mock.calls }).toStrictEqual({
      found: [70, ...Array.from({ length: 10 }, (_, last) => 700 + last)].map(
        (index) => `Person ${index}`
      ),
      marked: ["Person 702", "Person 999"],
      added: [[["person-999", "person-702"], "use"]],
    });
  });

  it("draws the next people as the reader scrolls near them", async () => {
    vi.stubGlobal("IntersectionObserver", InView);
    shown();
    await press("ArrowDown");
    const before = rows().length;
    const [next] = waiting.values();
    act(() => {
      next?.();
    });
    await settled();

    expect(rows().length).toBeGreaterThan(before);
    expect(rows().map(nameOf)).toStrictEqual(
      candidates.slice(0, rows().length).map(({ name }) => name)
    );
  });

  it("reaches the end of a long list with many small groups without hitting a render loop", async () => {
    vi.stubGlobal("IntersectionObserver", InView);
    const grouped: ComboboxItems = Array.from({ length: 60 }, (_, group) => ({
      type: "group",
      label: `Team ${group}`,
      items: [
        { value: `item-${group * 2}`, label: `Person ${group * 2}` },
        { value: `item-${group * 2 + 1}`, label: `Person ${group * 2 + 1}` },
      ],
    }));
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Combobox aria-label="Grouped people" items={grouped} />
        </I18nProvider>
      );
    });

    await press("ArrowDown");
    await press("ArrowUp");

    expect(active()).toBe("Person 119, 120 of 120");
    expect(rows().length).toBeLessThan(120);
  });

  it("draws a pre-selected value past the first run and updates list positions when filtering", async () => {
    vi.stubGlobal("IntersectionObserver", InView);
    const items: ComboboxItems = Array.from({ length: 200 }, (_, index) => ({
      value: `person-${index}`,
      label: `Person ${index}`,
    }));
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Combobox
            aria-label="Single person"
            defaultValue="person-150"
            items={items}
          />
        </I18nProvider>
      );
    });

    await press("ArrowDown");
    const chosen = active();
    const chosenRow = document.querySelector(
      `[id="${field().getAttribute("aria-activedescendant") ?? ""}"]`
    );
    const drawnOnOpen = rows().length;

    // Narrow to <= 50 matches: every match draws without manual position attributes.
    await type("Person 15");
    const narrowedCount = rows().length;
    const narrowedAttrs = rows().map((row) => [
      row.getAttribute("aria-posinset"),
      row.getAttribute("aria-setsize"),
    ]);

    expect({
      chosen,
      selected: chosenRow?.getAttribute("aria-selected"),
      drawnOnOpenLessThanAll: drawnOnOpen < 200,
      narrowedCount,
      narrowedHasManualPositions: narrowedAttrs.some(
        ([pos, size]) => pos !== null || size !== null
      ),
    }).toStrictEqual({
      chosen: "Person 150, 151 of 200",
      selected: "true",
      drawnOnOpenLessThanAll: true,
      narrowedCount: 11,
      narrowedHasManualPositions: false,
    });
  });
});
