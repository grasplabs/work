// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { TeammatesPort } from "./teammates.ts";
import {
  closePage,
  controls,
  field,
  missing,
  openPage,
  pageOf,
  press,
  settle,
  stillPort,
  textOf,
  thread,
  windowOf,
  write,
} from "./test-page.tsx";

// The pages of `/agents-look` about everyone's teammates: making one, the
// directory, the company, and what shows when there is nothing to show.

const never = () => {
  // What a person asks of their browser never changes here.
};

/** The first face on the page, as it is drawn now. */
const face = () =>
  document.querySelector('[data-slot="teammate-avatar"]')?.outerHTML;

/** A browser that asks for less motion, or doesn't. */
const motionOf = (reduced: boolean): void => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: never,
    removeEventListener: never,
  }));
};

describe("a new teammate", () => {
  afterEach(closePage);

  it("is made, shown beside a real answer, and woken once", async () => {
    const port = stillPort();
    const create = vi.fn<TeammatesPort["create"]>(
      async (made) => await port.create(made)
    );
    await openPage({ view: "new" }, { ...port, create });
    await press("Quote Follow-up");
    await write("Name", "Pip the Second");
    expect(field("Email handle").value).toBe("pip-the-second");
    await write("Email handle", "pip");
    await press("Cloud");
    await press("Violet");
    await press("Get started");
    expect(
      missing(
        document.body.textContent,
        "What you wrote",
        "What Pip the Second would draft"
      )
    ).toStrictEqual([]);
    await press("Wake it up", document, 2);
    expect(create.mock.calls.map(([made]) => made)).toMatchObject([
      { handle: "pip", look: { shape: "cloud", hue: "violet" } },
    ]);
    expect(thread()).toContain("I’m awake");
  });

  it("can't take a handle another one has", async () => {
    await openPage({ view: "new" });
    await write("Name", "Moss");
    await write("What should it own?", "Water the plants");
    await write("Email handle", "inbox");
    expect(document.body.textContent).toContain("Another teammate has this");
    await press("Get started");
    expect(controls("Wake")).toStrictEqual([]);
  });

  it.each([
    ["noah", { name: "Stock Watch", noah: true }],
    ["somebody", { name: "", noah: false }],
  ])(
    "asked for by an address that names %s, is for someone who works here",
    async (person, shown) => {
      await openPage({ view: "new", for: person });
      expect({
        name: field("Name").value,
        noah: document.body.textContent.includes("For Noah Jansen"),
      }).toStrictEqual(shown);
    }
  );

  it.each([
    ["looks straight ahead under reduced motion", true],
    ["looks after the pointer where motion is welcome", false],
  ])("%s", async (_, reduced) => {
    windowOf(1440);
    motionOf(reduced);
    await openPage({ view: "new" });
    const before = face();
    await act(async () => {
      document.querySelector('[data-slot="teammate-avatar"]')?.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 900,
          clientY: 300,
        })
      );
      await settle();
    });
    expect(face() === before).toBe(reduced);
  });
});

describe("the company's teammates", () => {
  afterEach(closePage);

  it("are found in the directory, and added once", async () => {
    const port = stillPort();
    await openPage({ view: "directory" }, port);
    const before = pageOf(port).teammates.length;
    await write("Search teammates", "no such thing");
    expect(document.body.textContent).toContain("Nothing matches your search");
    await write("Search teammates", "best customers");
    await press("Add Lead Scout", document, 2);
    expect(pageOf(port).teammates.length - before).toBe(1);
    expect(textOf("h1")).toBe("Lead Scout");
  });

  it("stand beside the people they work for, with a way to fill a gap", async () => {
    const { places } = await openPage({ view: "company" });
    expect(document.body.textContent).toContain("3 suggested gaps");
    await press("Add teammate for Noah Jansen");
    expect(places).toStrictEqual([{ view: "new", for: "noah" }]);
  });

  it.each(["company", "directory", "new"] as const)(
    "have a way back on %s where the sidebar is a sheet",
    async (view) => {
      windowOf(390);
      const { places } = await openPage({ view, mode: "preview" });
      await press("Back to teammates");
      expect(places).toStrictEqual([{ mode: "preview" }]);
    }
  );
});

describe("what can't be shown", () => {
  afterEach(closePage);

  it("says a teammate isn't there, and leads back", async () => {
    const { places } = await openPage({ item: "gone" });
    expect(textOf("h1")).toBe("Teammate not found");
    await press("Back to your teammates");
    expect(places).toStrictEqual([{}]);
  });

  it("says that it is being read", async () => {
    const loading = { status: "loading" as const };
    await openPage({}, { ...stillPort(), state: () => loading });
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it("tries again, or goes to the preview, when it couldn't be read", async () => {
    const failed = { status: "failed" as const, why: "Grasp didn’t answer." };
    const list = vi.fn<TeammatesPort["list"]>(async () => {
      await Promise.resolve();
    });
    const { places } = await openPage(
      {},
      { ...stillPort(), mode: "live", state: () => failed, list }
    );
    expect(document.body.textContent).toContain("Grasp didn’t answer.");
    await press("Try again");
    await press("See the preview");
    expect({ asked: list.mock.calls.length, places }).toStrictEqual({
      asked: 1,
      places: [{ mode: "preview" }],
    });
  });
});
