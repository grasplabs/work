import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type { OpportunityDeck } from "@grasp-os/shared/opportunity-deck";
import { describe, expect, it } from "vite-plus/test";

import {
  deckHtml,
  deckLogoDomains,
  mapPagesOf,
} from "../src/clients/deck-html.ts";
import fixture from "./opportunity-deck.fixture.json";

// The opportunity deck drawn as one HTML file (src/clients/deck-html.ts),
// from a deck as core keeps it: a made-up freight forwarder's four pieces
// of work. The file must open with no network (nothing it names is
// fetched) and nothing the deck says may end its script and run as code.

const deck: OpportunityDeck = opportunityDeckSchema.parse(fixture);

/** How many processes each map slide lists, for a deck of `count`. */
const pageSizes = (count: number): number[] =>
  mapPagesOf(count).map((page) => page.length);

/** The code of every script in `html` that isn't data. */
const pageScripts = (html: string): string[] =>
  [...html.matchAll(/<script(?<attributes>[^>]*)>(?<code>.*?)<\/script>/gsu)]
    .filter(({ groups }) => !(groups?.attributes ?? "").includes("json"))
    .map(({ groups }) => groups?.code ?? "");

/** Every `<script` and `</script` in `html`. */
const scriptTags = (html: string): number =>
  html.match(/<\/?script\b/giu)?.length ?? 0;

describe("the opportunity deck as one HTML file", () => {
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

  it("lists the processes over as many map slides as fit, none cut off: 1, 10 and 20", () => {
    expect({
      one: pageSizes(1),
      ten: pageSizes(10),
      twenty: pageSizes(20),
      everyOne: mapPagesOf(20).flat(),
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
      one: [1],
      ten: [10],
      twenty: [10, 10],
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
