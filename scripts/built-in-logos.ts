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
 * It asks the website as connect does for a connector made from a URL
 * (apps/connect/src/logo-dev.ts): the registrable domain of the server's
 * host, or the brand's own, over `https` on its default port, without
 * credentials, at most two redirects for each request, and a raster image
 * by its own bytes, never an SVG. The homepage, and what is asked for at a
 * fixed path, stay on that domain.
 *
 * One rule is this script's alone: an icon the homepage declares may be on
 * another public host, as a website made with a site builder keeps its
 * files on the builder's. Connect refuses that, and must: it runs unseen in
 * a client's deployment, for whatever address an admin enters, so a page
 * there could send it anywhere and nobody looks at what comes back. Here a
 * person runs it on their own machine, for the vendors this repo names, and
 * looks at each file before it ships.
 *
 * The domain and the image's type are worked out by connect's own code.
 * What asks the website is written here again, as connect's (logos.ts)
 * reads a page with workerd's HTMLRewriter, which Node hasn't, and keeps it
 * for requests that come at once. Nothing is sent but a generic client name.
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
import { maxBuiltInLogoBytes } from "../apps/web/src/connections/built-in-logo-size.ts";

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
  attentive: "attentive.com",
  brandfetch: "brandfetch.com",
  dub: "dub.co",
  factorial: "factorial.com",
  fellow: "fellow.ai",
  frontify: "frontify.com",
  globalping: "globalping.io",
  "help-scout": "helpscout.com",
  lightfield: "lightfield.com",
  outreach: "outreach.ai",
  pipedrive: "pipedrive.com",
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
  // Its framework's own icon.
  "sleekplan",
  // A name too small to read.
  "unstructured",
]);

/**
 * Most of a homepage read, in bytes: more than the 64 KB connect reads, as
 * several vendors' pages declare their icon after their styles, further in.
 */
const maxPageBytes = 512 * 1024;

/** How long a website may take over each thing asked of it. */
const timeoutMs = 15_000;

/** Most redirects followed for each. */
const maxRedirects = 2;

/** The statuses that send on to another address. */
const redirects: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** How many websites are asked at once. */
const atOnce = 8;

/** Each type's file name ending: those a website's icon may be. */
const extensions: Partial<Record<CatalogLogoType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/x-icon": "ico",
};

/** `named`, as a page at `base` wrote it, if it is on a public host; on `domain`'s, where given. */
const onWeb = (named: string, base: URL, domain?: string): URL | undefined => {
  const url = URL.parse(named, base.href);
  if (
    url === null ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return undefined;
  }
  const own = publicDomainOf(url);
  return own !== undefined && (domain === undefined || own === domain)
    ? url
    : undefined;
};

/** The first `most` bytes of `body`, which is cancelled once they are read. */
const firstBytes = async (
  body: ReadableStream<Uint8Array>,
  most: number
): Promise<Uint8Array> => {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let left = most;
  while (left > 0) {
    // oxlint-disable-next-line no-await-in-loop -- a stream reads in order
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    parts.push(value.subarray(0, left));
    left -= value.byteLength;
  }
  await reader.cancel();
  return new Uint8Array(Buffer.concat(parts));
};

/**
 * The first `most` bytes of what answers at `from`, after its redirects, all
 * on `domain` where given; none where nothing does.
 */
const ask = async (
  from: URL,
  accept: string,
  most: number,
  domain?: string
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
      if (response.ok && response.body !== null) {
        // oxlint-disable-next-line no-await-in-loop -- the last one's body
        return { at, bytes: await firstBytes(response.body, most) };
      }
      // oxlint-disable-next-line no-await-in-loop -- each redirect in turn
      await response.body?.cancel();
      const location = redirects.has(response.status)
        ? response.headers.get("location")
        : null;
      const to = location === null ? undefined : onWeb(location, at, domain);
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
): DefaultTreeAdapterTypes.Element[] => {
  const elements: DefaultTreeAdapterTypes.Element[] = [];
  const left = node.childNodes.toReversed();
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    if (defaultTreeAdapter.isElementNode(next)) {
      elements.push(next);
      // One at a time: a page may have more children than a call takes.
      for (const child of next.childNodes.toReversed()) {
        left.push(child);
      }
    }
  }
  return elements;
};

/** Attribute `name` of `element`, or an empty text. */
const attribute = (
  element: DefaultTreeAdapterTypes.Element,
  name: string
): string => element.attrs.find((each) => each.name === name)?.value ?? "";

/** An icon a website has, as far as is known before it is asked for. */
interface Candidate {
  url: URL;
  /** The domain it must stay on: none for one the homepage declares. */
  domain?: string;
  width: number;
}

/** How wide a touch icon is where nothing says: what Apple asks for. */
const touchWidth = 180;

/** The icons `page` declares, wherever they are. */
const declaredIcons = (page: string, at: URL): Candidate[] => {
  const elements = elementsOf(parse(page));
  const named = elements.find(({ tagName }) => tagName === "base");
  const base = (named && URL.parse(attribute(named, "href"), at.href)) ?? at;
  return elements.flatMap((element) => {
    const rel = attribute(element, "rel").toLowerCase().split(/\s+/u);
    const touch =
      rel.includes("apple-touch-icon") ||
      rel.includes("apple-touch-icon-precomposed");
    const href = attribute(element, "href").trim();
    const url = href === "" ? undefined : onWeb(href, base);
    const widths = attribute(element, "sizes")
      .split(/\s+/u)
      .map((size) => Number(size.toLowerCase().split("x")[0]) || 0);
    return element.tagName === "link" &&
      (touch || rel.includes("icon")) &&
      url !== undefined
      ? [{ url, width: Math.max(...widths) || (touch ? touchWidth : 0) }]
      : [];
  });
};

/** An icon to save, and how its file's name ends. */
interface Icon {
  bytes: Uint8Array;
  extension: string;
}

/** The icon at a candidate's address, if it is one to save. */
const iconAt = async ({
  url,
  domain,
}: Candidate): Promise<Icon | undefined> => {
  const answer = await ask(
    url,
    "image/*",
    // One more than may be saved, which tells one that is larger.
    maxBuiltInLogoBytes + 1,
    domain
  );
  const type = answer === undefined ? undefined : logoTypeOf(answer.bytes);
  const extension = type === undefined ? undefined : extensions[type];
  return answer === undefined ||
    answer.bytes.byteLength > maxBuiltInLogoBytes ||
    extension === undefined
    ? undefined
    : { bytes: answer.bytes, extension };
};

/** The widest icon `host` has, on `domain`, of those that can be saved; its favicon for want of any. */
const iconFrom = async (
  host: string,
  domain: string
): Promise<Icon | undefined> => {
  const site = new URL(`https://${host}/`);
  const page = await ask(site, "text/html", maxPageBytes, domain);
  const candidates = [
    {
      url: new URL("/apple-touch-icon.png", site),
      domain,
      width: touchWidth,
    },
    ...(page === undefined
      ? []
      : declaredIcons(new TextDecoder().decode(page.bytes), page.at)),
  ].toSorted((a, b) => b.width - a.width);
  for (const candidate of [
    ...candidates,
    { url: new URL("/favicon.ico", site), domain, width: 0 },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- the next only without this one
    const icon = await iconAt(candidate);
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
