import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type { OpportunityDeck } from "@grasp-os/shared/opportunity-deck";
import { describe, expect, it } from "vite-plus/test";

import { deckHtml, deckLogoDomains } from "../src/clients/deck-html.ts";
import fixture from "./opportunity-deck.fixture.json";

// The opportunity deck drawn as one HTML file (src/clients/deck-html.ts),
// from a deck as core keeps it: a made-up freight forwarder's four pieces
// of work. The file must open with no network (nothing it names is
// fetched) and nothing the deck says may end its script and run as code.

const deck: OpportunityDeck = opportunityDeckSchema.parse(fixture);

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
});
