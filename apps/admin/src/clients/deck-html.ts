/**
 * The opportunity deck drawn as one HTML file (`@grasp-os/shared/opportunity-deck`):
 * the page Grasp presents from, every slide in it, with its fonts, icons and
 * the tools' logos inlined, so it opens anywhere without a network and prints
 * to PDF slide by slide (opportunity-deck.html's print rules). Nothing in it
 * is fetched once it is saved.
 *
 * The tools' logos are fetched once per drawing from logos.hunter.io, by the
 * company domain each tool goes by (`deckBrands`); Microsoft's own apps,
 * which have no domain of their own there, come from the admin
 * (opportunity-deck-logos.json). A logo that doesn't come shows the tool's
 * name alone.
 */
import "@tanstack/react-start/server-only";
import { toBase64 } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import { deckBrands } from "@grasp-os/shared/opportunity-deck";
import type { OpportunityDeck } from "@grasp-os/shared/opportunity-deck";
import geistCommon from "@grasp-os/ui/styles/fonts/geist-common.woff2?inline";
import geistLatin from "@grasp-os/ui/styles/fonts/geist-latin.woff2?inline";
import geistMonoCommon from "@grasp-os/ui/styles/fonts/geist-mono-common.woff2?inline";
import geistMonoLatin from "@grasp-os/ui/styles/fonts/geist-mono-latin.woff2?inline";
import geistSerifCommon from "@grasp-os/ui/styles/fonts/geist-serif-common.woff2?inline";
import geistSerif from "@grasp-os/ui/styles/fonts/geist-serif.woff2?inline";

import icons from "./opportunity-deck-icons.json";
import ownLogos from "./opportunity-deck-logos.json";
import template from "./opportunity-deck.html?raw";

import geistMonoCss from "@grasp-os/ui/styles/fonts/geist-mono.css?raw";
import geistSerifCss from "@grasp-os/ui/styles/fonts/geist-serif.css?raw";
import geistCss from "@grasp-os/ui/styles/fonts/geist.css?raw";

/** Each font file beside the sheets, as the sheets name it, inlined. */
const fontFiles: Record<string, string> = {
  "geist-common.woff2": geistCommon,
  "geist-latin.woff2": geistLatin,
  "geist-mono-common.woff2": geistMonoCommon,
  "geist-mono-latin.woff2": geistMonoLatin,
  "geist-serif-common.woff2": geistSerifCommon,
  "geist-serif.woff2": geistSerif,
};

/** The three families' sheets, every file in them inlined. */
const fonts = (): string =>
  [geistCss, geistSerifCss, geistMonoCss]
    .join("\n")
    .replaceAll(
      /url\("\.\/(?<file>[a-z-]+\.woff2)"\)/gu,
      (whole, file: string) =>
        fontFiles[file] === undefined ? whole : `url("${fontFiles[file]}")`
    );

/** The carriers' portals, one column and one pill with both carriers' logos. */
const carriers = "Carrier portals";

/** Where the systems slide puts every system past its columns. */
const otherSystems = "Other systems";

/** The most columns the systems slide has (`.mx`, opportunity-deck.html). */
const systemsMost = 8;

/**
 * The system a tool counts under on the systems slide: a brand the deck
 * knows by its name, any other by its own words, the first way `named`
 * met them written (by lower case), so "Zendesk" and "zendesk" are one.
 */
const systemOf = (tool: string, named: Map<string, string>): string | null => {
  if (/maersk|\bmsc\b|carrier portal/iu.test(tool)) {
    return carriers;
  }
  const brand = deckBrands.find(({ match }) => match.test(tool))?.name;
  if (brand !== undefined) {
    return brand;
  }
  const words = tool.trim().replaceAll(/\s+/gu, " ");
  if (words === "") {
    return null;
  }
  const key = words.toLocaleLowerCase();
  const first = named.get(key) ?? words;
  named.set(key, first);
  return first;
};

/**
 * The most rows one list slide holds in its 900 px, under its title
 * (opportunity-deck.html): the map's of 41 px (`.li`), the systems' of 35
 * (`.mx-c`), and where the time goes, 47 (`.row`), with a note under them.
 */
export const listRowsMost = { map: 12, systems: 12, time: 10 } as const;

/**
 * The rows each slide of a list of `count` holds, by their place in it: as
 * few slides as `most` a slide allows, the rows spread evenly over them.
 */
export const listPagesOf = (
  count: number,
  most: number = listRowsMost.map
): number[][] => {
  const pages = Math.max(1, Math.ceil(count / most));
  const each = Math.ceil(count / pages);
  return Array.from({ length: pages }, (_, page) =>
    Array.from(
      { length: Math.max(0, Math.min(each, count - page * each)) },
      (_one, at) => page * each + at
    )
  );
};

/** JSON inside a `<script>` element: nothing in it can close the element. */
const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

/** The deck as the page reads it (`D`, `PH`, `AL` in opportunity-deck.html). */
const pageData = (deck: OpportunityDeck) => {
  const used = new Map<string, number>();
  const named = new Map<string, string>();
  // Each process by its place in the deck (`key`): two teams may name their work alike.
  const counted = deck.processes.map((process, index) => {
    // By a tool's own words, which may be any: "constructor" too.
    const systems = new Map<string, number>();
    for (const { tool } of process.steps) {
      const system = tool === null ? null : systemOf(tool, named);
      if (system !== null) {
        systems.set(system, (systems.get(system) ?? 0) + 1);
      }
    }
    for (const name of systems.keys()) {
      used.set(name, (used.get(name) ?? 0) + 1);
    }
    return {
      ...process,
      key: String(index),
      // Each as an own property, "__proto__" too (the page reads them as own).
      systems: Object.fromEntries(systems),
      ownExcel: /excel|spreadsheet|sheet/iu.test(process.own ?? ""),
    };
  });
  // The most used systems, each a column; past the columns, the rest in
  // one, so no tool a step names drops off the slide.
  const ranked = [...used]
    .toSorted((a, b) => b[1] - a[1])
    .map(([name]) => name);
  const shown =
    ranked.length > systemsMost ? ranked.slice(0, systemsMost - 1) : ranked;
  const rest = new Set(ranked.slice(shown.length));
  const processes = counted.map((process) => ({
    ...process,
    // On a system past the columns: marked under `otherSystems`.
    other: Object.keys(process.systems).some((name) => rest.has(name)),
  }));
  const phases = Object.fromEntries(
    deck.processes.flatMap((process, index) =>
      process.phases.length > 0 ? [[String(index), process.phases]] : []
    )
  );
  const agentLabels = Object.fromEntries(
    deck.processes.flatMap((process, index) =>
      Object.entries(process.agentLabels).map(([run, label]) => [
        `${index}|${run}`,
        label,
      ])
    )
  );
  return {
    data: {
      ...deck,
      processes,
      mapPages: listPagesOf(processes.length, listRowsMost.map),
      systemPages: listPagesOf(processes.length, listRowsMost.systems),
      timePages: listPagesOf(
        processes.filter(({ hours }) => hours !== null).length,
        listRowsMost.time
      ),
      systems: rest.size > 0 ? [...shown, otherSystems] : shown,
      brands: deckBrands.map(({ name, match }) => [name, match.source]),
    },
    phases,
    agentLabels,
  };
};

/** The tools the deck shows a logo for, with the domain to fetch it for, or none for one the admin keeps. */
export const deckLogoDomains = (
  deck: OpportunityDeck
): Map<string, string | null> => {
  const named = new Map<string, string | null>();
  for (const process of deck.processes) {
    for (const { tool } of process.steps) {
      if (tool === null) {
        continue;
      }
      for (const brand of deckBrands) {
        if (brand.match.test(tool)) {
          named.set(brand.name, brand.domain);
        }
      }
    }
  }
  return named;
};

/** The longest a logo may be: a company's mark, never a page. */
const logoMaxBytes = 64 * 1024;

/** A logo from logos.hunter.io for `domain`, as a data URI; null when none came. */
const hunterLogo = async (domain: string): Promise<string | null> => {
  try {
    const response = await fetch(
      `https://logos.hunter.io/${encodeURIComponent(domain)}`,
      {
        redirect: "follow",
        signal: AbortSignal.timeout(5000),
      }
    );
    const body: ReadableStream<Uint8Array> | null = response.body;
    const type = response.headers.get("content-type") ?? "";
    if (
      !response.ok ||
      body === null ||
      !/^image\/(?:png|jpeg|webp|avif|svg\+xml|gif)$/u.test(
        type.split(";")[0] ?? ""
      )
    ) {
      await body?.cancel();
      return null;
    }
    const bytes = await readAtMost(body, logoMaxBytes);
    return bytes === undefined || bytes.byteLength === 0
      ? null
      : `data:${type.split(";")[0]};base64,${toBase64(bytes)}`;
  } catch {
    return null;
  }
};

/** Every tool's logo the deck shows, by its name: the admin's own, or fetched. */
export const deckLogos = async (
  deck: OpportunityDeck
): Promise<Record<string, string>> => {
  const own: Record<string, string> = ownLogos;
  const logos: Record<string, string> = {};
  await Promise.all(
    [...deckLogoDomains(deck)].map(async ([name, domain]) => {
      const logo =
        domain === null ? (own[name] ?? null) : await hunterLogo(domain);
      if (logo !== null) {
        logos[name] = logo;
      }
    })
  );
  return logos;
};

/** The deck as one HTML file, with `logos` by tool name. */
export const deckHtml = (
  deck: OpportunityDeck,
  logos: Record<string, string>
): string => {
  const { data, phases, agentLabels } = pageData(deck);
  const page = template
    .replace("/*FONTS*/", () => fonts())
    .replace("__DATA__", () => scriptJson(data))
    .replace("__ICONS__", () => scriptJson(icons))
    .replace("__PHASES__", () => scriptJson(phases))
    .replace("__AGENTL__", () => scriptJson(agentLabels))
    .replace("__LOGOS__", () => scriptJson(logos));
  return `<!doctype html>\n<html lang="${deck.locale}">\n<head>\n<meta name="viewport" content="width=device-width, initial-scale=1">\n${page}\n</html>\n`;
};
