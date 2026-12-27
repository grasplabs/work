/**
 * Fill missing logo.png files with Logo.dev outside CI. Remove a logo to
 * refresh it. Review the images before committing. A connector Logo.dev
 * has no usable logo for keeps none, and the web draws its letter mark.
 *
 *   LOGO_DEV_SECRET_KEY=… vp run built-in-logos
 *
 * scripts/connectors/catalog-add.ts fetches the logos of the apps it adds here too.
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

import { PNG } from "pngjs";

import {
  connectorEntries,
  connectorFolder,
  readCatalog,
} from "../../apps/connect/build.ts";
import {
  logoDevLogo,
  LogoUnavailableError,
} from "../../apps/connect/src/logos/logo-dev.ts";
import { logoDomainOf } from "../../apps/connect/src/logos/logo-domain.ts";
import {
  logoTypeOf,
  maxBuiltInLogoBytes,
} from "../../apps/connect/src/logos/logo-type.ts";

/** What Logo.dev gave for a domain, and why it isn't saved, if it isn't. */
export interface FoundLogo {
  /** The PNG it gave, if it gave one. */
  image: Uint8Array | undefined;
  /** Why it isn't saved: none for a logo that is. */
  flaws: string[];
  /** Whether Logo.dev didn't answer, which may pass: run again later. */
  unanswered: boolean;
}

// What a logo stands on in the product: Damsko's light card, white, which
// the web keeps under a picture in dark mode too (apps/web's
// connections/logo-ground.ts). A logo is judged as it shows on it.
const ground = [255, 255, 255] as const;

/** The fewest pixels a side may have: BrandIcon's largest tile at 2x. */
const minSide = 64;
/** How much longer one side may be than the other. */
const maxAspect = 1.5;
/** Its share of pixels, under which a mark is too little to see. */
const minMarkShare = 0.03;
/** Its share of see-through pixels, from which a logo is drawn on nothing. */
const clearShare = 0.25;
/** The contrast with the ground (WCAG's ratio) under which a pixel is lost on it. */
const minContrast = 1.25;
/** Its share of pixels one colour has, from which a logo is that colour alone. */
const oneColourShare = 0.98;
/** How far apart two colours may be, in any channel, and be one. */
const sameColour = 24;
/** A larger image than Logo.dev ever sends for its size of 128 isn't read. */
const maxReadSide = 1024;

/** A channel's linear light (WCAG 2's relative luminance). */
const linear = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const luminance = ([red, green, blue]: readonly number[]): number =>
  0.2126 * linear(red ?? 0) +
  0.7152 * linear(green ?? 0) +
  0.0722 * linear(blue ?? 0);

const groundLuminance = luminance(ground);

/** The contrast of `colour` with the ground, as WCAG 2 measures it. */
const contrastWithGround = (colour: readonly number[]): number => {
  const own = luminance(colour);
  const [light, dark] =
    own > groundLuminance ? [own, groundLuminance] : [groundLuminance, own];
  return (light + 0.05) / (dark + 0.05);
};

const isSameColour = (one: readonly number[], other: readonly number[]) =>
  one.every((value, at) => Math.abs(value - (other[at] ?? 0)) <= sameColour);

/**
 * A PNG's width and height, from its header (its signature, then its IHDR
 * chunk), before anything is decoded; none for bytes that don't start so.
 */
const sidesOf = (png: Uint8Array): [number, number] | undefined => {
  if (
    png.byteLength < 24 ||
    logoTypeOf(png) !== "image/png" ||
    new TextDecoder().decode(png.subarray(12, 16)) !== "IHDR"
  ) {
    return undefined;
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
};

/**
 * What keeps the PNG `png` from being a logo people can see on the ground
 * it stands on: too small, far from square, nearly empty, one colour, or
 * light on nothing, so it vanishes. None for one that is fine.
 */
export const logoFlaws = (png: Uint8Array): string[] => {
  const sides = sidesOf(png);
  if (sides === undefined) {
    return ["not a PNG that can be read"];
  }
  const [width, height] = sides;
  if (width > maxReadSide || height > maxReadSide) {
    return [`larger than Logo.dev sends (${width}×${height})`];
  }
  let data: Uint8Array;
  try {
    ({ data } = PNG.sync.read(Buffer.from(png)));
  } catch {
    return ["not a PNG that can be read"];
  }
  const flaws: string[] = [];
  if (Math.min(width, height) < minSide) {
    flaws.push(`too small (${width}×${height})`);
  }
  if (Math.max(width, height) > maxAspect * Math.min(width, height)) {
    flaws.push(`far from square (${width}×${height})`);
  }
  const pixels = width * height;
  if (pixels === 0) {
    return [...flaws, "nearly empty"];
  }
  let marked = 0;
  let clear = 0;
  /** Each colour as it shows, by a sixteenth of each channel: its count, and the first one seen. */
  const colours = new Map<string, { count: number; colour: number[] }>();
  const shown: number[][] = [];
  for (let at = 0; at < data.length; at += 4) {
    const alpha = (data[at + 3] ?? 0) / 255;
    const colour = ground.map((under, channel) =>
      Math.round((data[at + channel] ?? 0) * alpha + under * (1 - alpha))
    );
    shown.push(colour);
    if (alpha < 0.5) {
      clear += 1;
    }
    if (contrastWithGround(colour) >= minContrast) {
      marked += 1;
    }
    const key = colour.map((value) => Math.floor(value / 16)).join(",");
    const seen = colours.get(key);
    if (seen === undefined) {
      colours.set(key, { count: 1, colour });
    } else {
      seen.count += 1;
    }
  }
  if (marked / pixels < minMarkShare) {
    flaws.push(
      clear / pixels >= clearShare && (pixels - clear) / pixels >= minMarkShare
        ? "light on a clear ground: it vanishes on the light ground"
        : "nearly empty"
    );
    return flaws;
  }
  let top: { count: number; colour: readonly number[] } = {
    count: 0,
    colour: ground,
  };
  for (const each of colours.values()) {
    if (each.count > top.count) {
      top = each;
    }
  }
  const alike = shown.filter((colour) =>
    isSameColour(colour, top.colour)
  ).length;
  if (alike / pixels >= oneColourShare) {
    flaws.push("one colour, with no mark on it");
  }
  return flaws;
};

/** Logo.dev's logo for `domain`, judged. */
const lookUp = async (key: string, domain: string): Promise<FoundLogo> => {
  let logo: Awaited<ReturnType<typeof logoDevLogo>>;
  try {
    logo = await logoDevLogo(key, domain);
  } catch (error) {
    if (!(error instanceof LogoUnavailableError)) {
      throw error;
    }
    return {
      image: undefined,
      flaws: [`${error.message}: run again later`],
      unanswered: true,
    };
  }
  if (logo === null) {
    return {
      image: undefined,
      flaws: [`Logo.dev has none for ${domain}`],
      unanswered: false,
    };
  }
  // Only a PNG is ever saved, or shown for the review.
  if (logo.contentType !== "image/png") {
    return {
      image: undefined,
      flaws: [`not a PNG (${logo.contentType})`],
      unanswered: false,
    };
  }
  const image = logo.bytes;
  const flaws = logoFlaws(image);
  if (image.byteLength > maxBuiltInLogoBytes) {
    flaws.push(`over ${maxBuiltInLogoBytes / 1024} KiB`);
  }
  return { image, flaws, unanswered: false };
};

/**
 * Logo.dev's logos for `domains`, each judged: saved only without flaws.
 * Stays below 100 API calls per minute and five concurrent requests.
 */
export const lookUpLogos = async (
  key: string,
  domains: Iterable<string>
): Promise<Map<string, FoundLogo>> => {
  const found = new Map<string, FoundLogo>();
  const wanted = [...new Set(domains)];
  const batchSize = 4;
  for (let at = 0; at < wanted.length; at += batchSize) {
    const start = Date.now();
    const batch = wanted.slice(at, at + batchSize);
    // oxlint-disable-next-line no-await-in-loop -- limit requests to Logo.dev
    const results = await Promise.all(
      batch.map(async (domain) => await lookUp(key, domain))
    );
    for (const [index, result] of results.entries()) {
      found.set(batch[index] ?? "", result);
    }
    if (at + batchSize < wanted.length) {
      // oxlint-disable-next-line no-await-in-loop -- pace each batch
      await wait(Math.max(0, 2500 - (Date.now() - start)));
    }
  }
  return found;
};

/** The key Logo.dev's API takes, from the environment. */
export const logoDevKey = (): string => {
  const key = process.env.LOGO_DEV_SECRET_KEY ?? "";
  if (key === "") {
    throw new Error("Set LOGO_DEV_SECRET_KEY to fetch catalog logos");
  }
  return key;
};

const logoFile = (entry: string) =>
  path.join(connectorFolder(entry), "logo.png");

const main = async (): Promise<void> => {
  parseArgs();
  const missing = connectorEntries().filter(
    (entry) => !existsSync(logoFile(entry))
  );
  if (missing.length === 0) {
    return;
  }
  const key = logoDevKey();
  const wanted = await readCatalog(missing);
  const domains = Map.groupBy(
    wanted,
    ({ domain, manifest: { mcp } }) => domain ?? (mcp && logoDomainOf(mcp))
  );
  const logos = await lookUpLogos(
    key,
    [...domains.keys()].filter((domain) => domain !== undefined)
  );
  for (const [domain, connectors] of domains) {
    const logo = domain === undefined ? undefined : logos.get(domain);
    const names = connectors.map(({ manifest }) => manifest.name).join(", ");
    if (logo?.image === undefined || logo.flaws.length > 0) {
      console.warn(
        `No usable logo for ${names}: ${logo?.flaws.join("; ") ?? "no public domain"}`
      );
      if (logo?.unanswered === true) {
        process.exitCode = 1;
      }
      continue;
    }
    for (const { entry, manifest } of connectors) {
      writeFileSync(logoFile(entry), logo.image, { flag: "wx" });
      console.info(`${manifest.name}/logo.png (${logo.image.length} bytes)`);
    }
  }
};

if (import.meta.main) {
  await main();
}
