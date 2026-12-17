/**
 * Saves the logos of the built-ins that only serve their vendor's MCP
 * server (apps/connect/vendor-servers.ts), as files the web app ships
 * (apps/web/src/connections/saved-logos.ts): each the icon the vendor's own
 * website serves, so no deployment ever asks anyone for one. A person runs
 * it after adding a built-in, looks at what it saved, and commits it;
 * neither CI nor the build does.
 *
 *   node scripts/built-in-logos.ts            the built-ins without a file
 *   node scripts/built-in-logos.ts <id>...    those again, over their files
 *
 * An icon that is wrong, blank, a framework's own or unreadable at 32
 * pixels is deleted, and its built-in named in {@link withoutFile}, so the
 * next run leaves it be.
 *
 * Its rules are those connect keeps for a connector made from a URL
 * (apps/connect/src/logo-dev.ts): only `https://` on one domain, the registrable
 * domain of the server's host or of the brand's website; at most two
 * redirects, and a declared icon, only on that same domain; and a raster
 * image by its own bytes, never an SVG. The domain and the image's type are
 * worked out by connect's own code. What asks the website is written here
 * again, as connect's (logos.ts) reads a page with workerd's HTMLRewriter,
 * which Node hasn't, and keeps it for requests that come at once. Nothing
 * is sent but a generic client name.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import type { CatalogLogoType } from "@grasp-os/shared/connect";
import { defaultTreeAdapter, parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

import { logoDomainOf, publicDomainOf } from "../apps/connect/src/logo-dev.ts";
import { logoTypeOf } from "../apps/connect/src/logo-type.ts";
import { vendorServers } from "../apps/connect/vendor-servers.ts";

/** Where the files are, each named by its built-in's ID. */
const folder = path.join(
  import.meta.dirname,
  "../apps/web/src/connections/built-in-logos"
);

/**
 * The brand's own domain, of each built-in whose server is on another one
 * that has no icon: one that redirects to the brand's, or is no website.
 */
const brandDomains: Readonly<Record<string, string>> = {
  brandfetch: "brandfetch.com",
  dub: "dub.co",
  factorial: "factorial.com",
  globalping: "globalping.io",
  "help-scout": "helpscout.com",
  lightfield: "lightfield.com",
  planetscale: "planetscale.com",
  runway: "runway.com",
  surfer: "surfer.ai",
  todoist: "todoist.com",
  userpilot: "userpilot.com",
};

/**
 * The built-ins that have no file on purpose: the web draws their mark
 * itself (its brands.ts), or the icon their website serves isn't one to
 * show.
 */
const withoutFile: ReadonlySet<string> = new Set([
  // Drawn by the web.
  "attio",
  "blitz",
  "canva",
  "lemlist",
  "linear",
  "notion",
  "sentry",
  // Only 16 pixels wide, blurred at 32.
  "pipedrive",
  // Its framework's own icon.
  "sleekplan",
  // A name too small to read.
  "elastic-email",
  "unstructured",
]);

/** Largest icon saved, in bytes. */
const maxBytes = 40 * 1024;

/** How long a website may take over each thing asked of it. */
const timeoutMs = 15_000;

/** Most redirects followed for each. */
const maxRedirects = 2;

/** How many websites are asked at once. */
const atOnce = 8;

/** Each type's file name ending: those a website's icon may be. */
const extensions: Partial<Record<CatalogLogoType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/x-icon": "ico",
};

/** `named`, as a page at `base` wrote it, if it is on `domain`'s own website. */
const onSite = (named: string, base: URL, domain: string): URL | undefined => {
  const url = URL.parse(named, base.href);
  return url !== null &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    publicDomainOf(url) === domain
    ? url
    : undefined;
};

/** What `domain`'s website answers at `from`, after its redirects; none where it doesn't. */
const ask = async (
  from: URL,
  domain: string,
  accept: string
): Promise<{ at: URL; bytes: Uint8Array } | undefined> => {
  const signal = AbortSignal.timeout(timeoutMs);
  let at = from;
  try {
    for (let followed = 0; followed <= maxRedirects; followed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each redirect in turn
      const response = await fetch(at, {
        headers: { accept, "user-agent": "probe" },
        redirect: "manual",
        signal,
      });
      if (response.ok) {
        // oxlint-disable-next-line no-await-in-loop -- the last one's body
        return { at, bytes: new Uint8Array(await response.arrayBuffer()) };
      }
      // oxlint-disable-next-line no-await-in-loop -- each redirect in turn
      await response.body?.cancel();
      const location = response.headers.get("location");
      const to = location === null ? undefined : onSite(location, at, domain);
      if (to === undefined) {
        return undefined;
      }
      at = to;
    }
  } catch {
    // No answer, or none in time: no icon from there.
  }
  return undefined;
};

/** The elements of `node`, in the order the page has them. */
const elementsOf = (
  node: DefaultTreeAdapterTypes.ParentNode
): DefaultTreeAdapterTypes.Element[] =>
  node.childNodes.flatMap((child) =>
    defaultTreeAdapter.isElementNode(child) ? [child, ...elementsOf(child)] : []
  );

/** Attribute `name` of `element`, or an empty text. */
const attribute = (
  element: DefaultTreeAdapterTypes.Element,
  name: string
): string => element.attrs.find((each) => each.name === name)?.value ?? "";

/** The icons `page` declares on its own domain, a touch icon first, then the widest. */
const declaredIcons = (page: string, at: URL, domain: string): URL[] => {
  const elements = elementsOf(parse(page));
  const href = elements.find(({ tagName }) => tagName === "base");
  const base = (href && URL.parse(attribute(href, "href"), at.href)) ?? at;
  return elements
    .flatMap((element) => {
      const rel = attribute(element, "rel").toLowerCase().split(/\s+/u);
      const touch = rel.includes("apple-touch-icon");
      const url = onSite(attribute(element, "href"), base, domain);
      return element.tagName === "link" &&
        (touch || rel.includes("icon")) &&
        url !== undefined
        ? [
            {
              url,
              touch,
              width: Number(attribute(element, "sizes").split("x")[0]) || 0,
            },
          ]
        : [];
    })
    .toSorted((a, b) => Number(b.touch) - Number(a.touch) || b.width - a.width)
    .map(({ url }) => url);
};

/** An icon to save, and how its file's name ends. */
interface Icon {
  bytes: Uint8Array;
  extension: string;
}

/** The icon at `from` on `domain`'s website, if it is one to save. */
const iconAt = async (from: URL, domain: string): Promise<Icon | undefined> => {
  const answer = await ask(from, domain, "image/*");
  const type = answer === undefined ? undefined : logoTypeOf(answer.bytes);
  const extension = type === undefined ? undefined : extensions[type];
  return answer === undefined ||
    answer.bytes.byteLength > maxBytes ||
    extension === undefined
    ? undefined
    : { bytes: answer.bytes, extension };
};

/** The best icon `host` serves, on `domain`: its touch icon, one its homepage declares, its favicon. */
const iconFrom = async (
  host: string,
  domain: string
): Promise<Icon | undefined> => {
  const site = new URL(`https://${host}/`);
  const touch = await iconAt(new URL("/apple-touch-icon.png", site), domain);
  if (touch !== undefined) {
    return touch;
  }
  const page = await ask(site, domain, "text/html");
  const declared =
    page === undefined
      ? []
      : declaredIcons(new TextDecoder().decode(page.bytes), page.at, domain);
  for (const url of [...declared, new URL("/favicon.ico", site)]) {
    // oxlint-disable-next-line no-await-in-loop -- the next only without this one
    const icon = await iconAt(url, domain);
    if (icon !== undefined) {
      return icon;
    }
  }
  return undefined;
};

/** `domain`'s icon, from its `www` where the bare domain has none, or redirects there without TLS. */
const iconOf = async (domain: string) =>
  (await iconFrom(domain, domain)) ?? (await iconFrom(`www.${domain}`, domain));

/** The built-in a file is named after. */
const idOf = (file: string): string => path.parse(file).name;

const { positionals } = parseArgs({ allowPositionals: true });
const known = new Set(vendorServers.map(({ name }) => name));
const unknown = positionals.filter((id) => !known.has(id));
if (unknown.length > 0) {
  throw new Error(`No built-in is named ${unknown.join(", ")}`);
}

mkdirSync(folder, { recursive: true });
const saved = new Set(readdirSync(folder).map(idOf));
const wanted = vendorServers.filter(({ name }) =>
  positionals.length > 0
    ? positionals.includes(name)
    : !saved.has(name) && !withoutFile.has(name)
);

const save = async ({
  name,
  mcp,
}: (typeof vendorServers)[number]): Promise<string> => {
  const domain = brandDomains[name] ?? logoDomainOf(mcp);
  const icon = domain === undefined ? undefined : await iconOf(domain);
  if (icon === undefined) {
    return `${name}: none on ${domain ?? "a public domain"}`;
  }
  for (const file of readdirSync(folder)) {
    if (idOf(file) === name) {
      rmSync(path.join(folder, file));
    }
  }
  writeFileSync(path.join(folder, `${name}.${icon.extension}`), icon.bytes);
  return `${name}: ${icon.extension}, ${icon.bytes.byteLength} bytes`;
};

for (let from = 0; from < wanted.length; from += atOnce) {
  // oxlint-disable-next-line no-await-in-loop -- a few websites at a time
  const lines = await Promise.all(wanted.slice(from, from + atOnce).map(save));
  console.info(lines.join("\n"));
}
