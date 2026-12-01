import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type { OpportunityDeck } from "@grasp-os/shared/opportunity-deck";
import { Window } from "happy-dom";
import { describe, expect, it } from "vite-plus/test";

import fixture from "../../test/opportunity-deck.fixture.json";
import { deckHtml } from "../clients/deck-html.ts";

// The opportunity deck's page as it runs (src/clients/opportunity-deck.html,
// drawn by src/clients/deck-html.ts): its own script builds every slide
// from the deck in the file, here in a page of its own. What it may get
// wrong: a systems slide with no system to name, a tool whose name a
// plain object already holds taken for a logo, the systems slide's title
// counting what it shouldn't, and the map's list opening the wrong slide.

const deck: OpportunityDeck = opportunityDeckSchema.parse(fixture);

/** A slide as it renders: its label, its title and the logos in it. */
interface Slide {
  label: string;
  title: string;
  images: number;
  /** The systems slide's columns, each with how many processes are on it. */
  columns: { name: string; on: number }[];
  /** Each link to a process: the slide it opens, by its place, and the process it names. */
  goes: { to: number; names: string }[];
}

/** Each column of the systems grid by `names`, with how many of the row-by-row `cells` are on in it. */
const columnsOf = (
  names: readonly string[],
  cells: readonly boolean[]
): { name: string; on: number }[] =>
  names.map((name, at) => ({
    name,
    on: cells.filter((on, cell) => on && cell % names.length === at).length,
  }));

/** Every slide the page builds from `shown`, with `logos` by tool name. */
const slidesOf = async (
  shown: OpportunityDeck,
  logos: Record<string, string> = {}
): Promise<Slide[]> => {
  const page = new Window({
    url: "https://deck.test/",
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  });
  page.document.write(deckHtml(shown, logos));
  await page.happyDOM.waitUntilComplete();
  const slides = [...page.document.querySelectorAll("section.slide")].map(
    (slide) => ({
      label: slide.getAttribute("aria-label") ?? "",
      title: slide.querySelector("h2.title")?.textContent.trim() ?? "",
      images: slide.querySelectorAll(".mx-h img").length,
      columns: columnsOf(
        [...slide.querySelectorAll(".mx-h")].map((head) =>
          head.textContent.trim()
        ),
        // The grid's cells row by row, one per column.
        [...slide.querySelectorAll(".mx-c")].map((cell) =>
          cell.classList.contains("on")
        )
      ),
      goes: [...slide.querySelectorAll("button")]
        .filter((one) => one.dataset.go !== undefined)
        .map((one) => ({
          to: Number(one.dataset.go),
          names: (one.getAttribute("aria-label") ?? "").replace(/^Open /u, ""),
        })),
    })
  );
  await page.happyDOM.close();
  return slides;
};

/** `deck` with every step of the process at each place on the tool `tools` gives it there. */
const onTools = (tools: readonly (string | null)[]): OpportunityDeck => ({
  ...deck,
  processes: deck.processes.map((process, index) => ({
    ...process,
    own: null,
    steps: process.steps.map((step) => ({
      ...step,
      tool: tools[index % tools.length] ?? null,
    })),
  })),
});

/** The title of the first systems slide, if there is one. */
const systemsTitle = (slides: readonly Slide[]): string | null =>
  slides.find(({ label }) => label.startsWith("Systems"))?.title ?? null;

describe("the opportunity deck's page", () => {
  it("says how many processes the three most used systems reach, all or some", async () => {
    expect({
      fixture: systemsTitle(await slidesOf(deck)),
      all: systemsTitle(await slidesOf(onTools(["Zendesk", "Jira"]))),
      some: systemsTitle(
        await slidesOf(onTools(["Zendesk", "Jira", "Asana", "Trello"]))
      ),
    }).toStrictEqual({
      fixture: "All 4 processes run through CargoWise, Outlook or Excel.",
      all: "All 4 processes run through Zendesk or Jira.",
      some: "3 of 4 processes run through Zendesk, Jira or Asana.",
    });
  });

  it("has no systems slide when no step names a tool, and its map still opens each process", async () => {
    const slides = await slidesOf(onTools([null]));
    const links =
      slides.find(({ label }) => label.startsWith("The map"))?.goes ?? [];
    expect({
      systems: systemsTitle(slides),
      runThrough: slides.some(({ title }) => title.includes("run through")),
      links: links.length,
      // Each opens the slide of the process it names.
      astray: links.filter(({ to, names }) => slides[to]?.label !== names),
    }).toStrictEqual({
      systems: null,
      runThrough: false,
      links: deck.processes.length,
      astray: [],
    });
  });

  it("counts a tool named as a plain object's own word as any other, with the generic icon, never a logo", async () => {
    const slides = await slidesOf(
      onTools(["constructor", "toString", "__proto__", "valueOf"]),
      { CargoWise: "data:image/png;base64,AAAA" }
    );
    const systems = slides.find(({ label }) => label.startsWith("Systems"));
    expect({
      images: systems?.images,
      title: systems?.title,
      columns: systems?.columns,
    }).toStrictEqual({
      images: 0,
      title: "3 of 4 processes run through constructor, toString or __proto__.",
      columns: [
        { name: "constructor", on: 1 },
        { name: "toString", on: 1 },
        { name: "__proto__", on: 1 },
        { name: "valueOf", on: 1 },
      ],
    });
  });
});
