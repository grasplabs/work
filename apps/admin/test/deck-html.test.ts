import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type { OpportunityDeck } from "@grasp-os/shared/opportunity-deck";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  deckHtml,
  deckLogoDomains,
  listPagesOf,
  listRowsMost,
} from "../src/clients/deck-html.ts";
import fixture from "./opportunity-deck.fixture.json";

// The opportunity deck drawn as one HTML file (src/clients/deck-html.ts),
// from a deck as core keeps it: a made-up freight forwarder's four pieces
// of work. The file must open with no network (nothing it names is
// fetched) and nothing the deck says may end its script and run as code.

const deck: OpportunityDeck = opportunityDeckSchema.parse(fixture);

/** How many rows each slide of a list of `count` holds, `most` a slide. */
const pageSizes = (count: number, most: number): number[] =>
  listPagesOf(count, most).map((page) => page.length);

/** The code of every script in `html` that isn't data. */
const pageScripts = (html: string): string[] =>
  [...html.matchAll(/<script(?<attributes>[^>]*)>(?<code>.*?)<\/script>/gsu)]
    .filter(({ groups }) => !(groups?.attributes ?? "").includes("json"))
    .map(({ groups }) => groups?.code ?? "");

/** Every `<script` and `</script` in `html`. */
const scriptTags = (html: string): number =>
  html.match(/<\/?script\b/giu)?.length ?? 0;

/** What the systems slide reads of the deck as the page has it (`D`). */
const pageSystemsSchema = z.object({
  systems: z.array(z.string()),
  processes: z.array(
    z.object({ systems: z.record(z.string(), z.number()), other: z.boolean() })
  ),
});

/** The deck as the page reads it (`D`), from the file `deckHtml` makes. */
const dataOf = (html: string): z.infer<typeof pageSystemsSchema> =>
  pageSystemsSchema.parse(
    JSON.parse(
      /<script[^>]*id="data"[^>]*>(?<json>.*?)<\/script>/su.exec(html)?.groups
        ?.json ?? "null"
    )
  );

/** `deck` with each process's steps all on the tool `tools` gives it, by its place. */
const onTools = (tools: readonly string[]): OpportunityDeck => ({
  ...deck,
  processes: deck.processes.map((process, index) => ({
    ...process,
    steps: process.steps.map((step) => ({
      ...step,
      tool: tools[index % tools.length] ?? null,
    })),
  })),
});

describe("the opportunity deck as one HTML file", () => {
  it("shows every tool a step names on the systems slide, one the deck has no logo for by its name, and folds what doesn't fit into one column", () => {
    const unlisted = dataOf(
      deckHtml(onTools(["Zendesk", "Jira", "zendesk"]), {})
    );
    const many = dataOf(
      deckHtml(
        {
          ...deck,
          processes: deck.processes.map((process, index) => ({
            ...process,
            steps: process.steps.map((step, k) => ({
              ...step,
              tool: `Tool ${index}-${k}`,
            })),
          })),
        },
        {}
      )
    );
    const ownTools = dataOf(deckHtml(deck, {}));
    expect({
      unlisted: {
        systems: unlisted.systems,
        processes: unlisted.processes.map(({ systems }) => systems),
      },
      many: {
        columns: many.systems.length,
        last: many.systems.at(-1),
        // Each process is in a column shown: none of its tools vanishes.
        everyProcess: many.processes.every(
          ({ systems, other }) =>
            other ||
            Object.keys(systems).some((system) => many.systems.includes(system))
        ),
      },
      // The fixture's own tools without a brand: each counted, in a column or folded.
      fixture: ["Copier", "Tariff tool"].filter(
        (tool) => !ownTools.processes.some(({ systems }) => tool in systems)
      ),
    }).toStrictEqual({
      unlisted: {
        systems: ["Zendesk", "Jira"],
        processes: [
          { Zendesk: deck.processes[0]?.steps.length },
          { Jira: deck.processes[1]?.steps.length },
          { Zendesk: deck.processes[2]?.steps.length },
          { Zendesk: deck.processes[3]?.steps.length },
        ],
      },
      many: { columns: 8, last: "Other systems", everyProcess: true },
      fixture: [],
    });
  });

  it("carries the deck, its fonts and its logos inside, and fetches nothing", () => {
    const html = deckHtml(deck, { CargoWise: "data:image/png;base64,AAAA" });

    expect({
      doctype: html.startsWith("<!doctype html>"),
      company: html.includes(JSON.stringify(deck.company)),
      fontsInlined: !html.includes('url("./'),
      fontData: html.includes("data:font/woff2;base64,"),
      logo: html.includes('"CargoWise":"data:image/png;base64,AAAA"'),
      placeholders:
        /__(?:DATA|ICONS|PHASES|AGENTL|LOGOS)__|\/\*FONTS\*\//u.test(html),
      remote: /(?:src|href)="https?:/u.test(html),
    }).toStrictEqual({
      doctype: true,
      company: true,
      fontsInlined: true,
      fontData: true,
      logo: true,
      placeholders: false,
      remote: false,
    });
  });

  it("keeps what the deck says inside its script, however it is worded", () => {
    const hostile = "</script><script>alert(1)</script><!--";
    const plain = deckHtml(deck, {});
    const [first, ...rest] = deck.processes;
    if (first === undefined) {
      throw new Error("the fixture has no process");
    }
    const worded = deckHtml(
      {
        ...deck,
        company: hostile,
        processes: [{ ...first, title: hostile, own: hostile }, ...rest],
      },
      { [hostile]: hostile }
    );

    expect(scriptTags(worded)).toBe(scriptTags(plain));
  });

  it("names a logo for each brand the steps use once, with the domain to fetch it for, or none for one the admin keeps", () => {
    expect(
      Object.fromEntries(
        [...deckLogoDomains(deck)].toSorted(([a], [b]) => a.localeCompare(b))
      )
    ).toStrictEqual({
      CargoWise: "cargowise.com",
      Excel: null,
      "Exact Online": "exact.com",
      Maersk: "maersk.com",
      MSC: "msc.com",
      Outlook: null,
      Portbase: "portbase.com",
      SharePoint: null,
      Teams: null,
    });
  });

  it("keeps each process's phases and stop names apart, though two teams name their work alike", () => {
    const [first, second] = deck.processes;
    if (first === undefined || second === undefined) {
      throw new Error("the fixture has fewer than two processes");
    }
    const html = deckHtml(
      {
        ...deck,
        processes: [
          {
            ...first,
            title: "Invoice matching",
            phases: [{ name: "First team's", from: 1, to: first.steps.length }],
          },
          {
            ...second,
            title: "Invoice matching",
            phases: [
              { name: "Second team's", from: 1, to: second.steps.length },
            ],
          },
        ],
      },
      {}
    );
    const phases = /<script[^>]*id="phases"[^>]*>(?<json>.*?)<\/script>/su.exec(
      html
    )?.groups?.json;
    expect({
      first: phases?.includes("First team's"),
      second: phases?.includes("Second team's"),
    }).toStrictEqual({ first: true, second: true });
  });

  it("lists the processes over as many slides of each list as fit, none cut off: 1, 12, 13 and 20", () => {
    const counts = [1, 12, 13, 20];
    const sizes = (most: number) =>
      counts.map((count) => pageSizes(count, most));
    expect({
      map: sizes(listRowsMost.map),
      systems: sizes(listRowsMost.systems),
      time: sizes(listRowsMost.time),
      everyOne: listPagesOf(20, listRowsMost.time).flat(),
      // The page's own script still reads as script.
      script: pageScripts(deckHtml(deck, {})).every((code) => {
        try {
          // oxlint-disable-next-line no-new, no-new-func, typescript/no-implied-eval -- parsed, never run
          new Function(code);
          return true;
        } catch {
          return false;
        }
      }),
    }).toStrictEqual({
      map: [[1], [12], [7, 6], [10, 10]],
      systems: [[1], [12], [7, 6], [10, 10]],
      time: [[1], [6, 6], [7, 6], [10, 10]],
      everyOne: Array.from({ length: 20 }, (_, at) => at),
      script: true,
    });
  });

  it("is in the company's language: the page's lang, as the deck's words are", () => {
    const html = deckHtml({ ...deck, locale: "nl" }, {});
    expect(/<html lang="(?<lang>[a-z-]+)">/u.exec(html)?.groups?.lang).toBe(
      "nl"
    );
  });
});
