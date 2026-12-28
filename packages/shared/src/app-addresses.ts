import { z } from "zod";

import { toBase32 } from "./encoding.ts";

// Every App, its draft's preview and its card picture run at addresses of
// their own, on a domain apart from Grasp's (core's
// apps/pages/address-route.ts): a published App at `<key>…`, its draft at
// `draft-<key>…`, its card picture at `picture-<key>…`, each shown inside
// Grasp's frame. Each address is its own origin, so what one keeps in the
// browser (its cookie, its storage, its workers') no other App, no other
// address of the same App, and no page of Grasp's reaches.
//
// A page never holds two frames of one App origin: an App's published
// pages, its draft's preview and its card picture are three origins, and
// each view mounts at most one frame of each. Two frames of one origin
// could reach into each other's windows, past what each frame's start-up
// script locks (core's apps/pages/frame/document.ts); the browser keeps
// frames of two origins apart.
//
// Where those addresses are is one setting of core's, `APPS_ORIGIN`: the
// origin every App's address is made from, `*` standing for its label.
//
// - Hosted, the deployer sets `https://*-<client id>.<apps domain>`
//   (@grasp-os/shared/names, `appsDomain`): one DNS label per App, so the
//   zone's one wildcard certificate covers every App, and its client's id
//   in it, so the router finds the client's core by the client's own entry
//   in its map (apps/router).
// - On-prem, the install's one wildcard name, `https://*.apps.example.com`:
//   one DNS record and one certificate for it, from the install's own
//   resolver and certificate authority.
// - Locally, `http://*.apps.localhost:<core's port>`, which every browser and
//   Node resolve to this machine by themselves.
//
// Nothing reads an App from its address: core looks the whole host up in
// its table of addresses (core's apps/pages/addresses.ts), where an App's own
// is recorded as the App is opened, so a custom domain later is one more row.

/**
 * `APPS_ORIGIN` as core takes it: a scheme, then a host whose first label
 * is `*` or begins with it (`*-acme`), below a domain of at least one more
 * label, and perhaps a port. Lower case, as hosts are compared.
 */
const appsOriginPattern =
  /^(?<scheme>https?):\/\/\*(?<rest>(?:-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)?(?<domain>(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+))(?<port>:\d{1,5})?$/u;

export const appsOriginSchema = z.string().regex(appsOriginPattern);

interface AppsOriginParts {
  scheme: string;
  /** What follows `*` in the host: `-acme.graspusercontent.com`, `.apps.example.com`. */
  rest: string;
  /** The domain below the label: `.graspusercontent.com`, `.apps.example.com`. */
  domain: string;
  /** `:8787`, or empty. */
  port: string;
}

const partsOf = (appsOrigin: string): AppsOriginParts | undefined => {
  const groups = appsOriginPattern.exec(appsOrigin)?.groups;
  if (
    groups?.scheme === undefined ||
    groups.rest === undefined ||
    groups.domain === undefined
  ) {
    return undefined;
  }
  return {
    scheme: groups.scheme,
    rest: groups.rest,
    domain: groups.domain,
    port: groups.port ?? "",
  };
};

/** What an App's address runs: its published pages, its draft's preview, or its card picture. */
export type AppAddressKind = "published" | "draft" | "picture";

/** What marks each kind's label: it begins with it. */
const kindMarks: Readonly<Record<AppAddressKind, string>> = {
  published: "",
  draft: "draft-",
  picture: "picture-",
};

/** How many bytes of the App id's hash its key is: 80 bits, 16 base32 characters. */
const keyBytes = 10;

/**
 * The label of App `app`'s address of `kind`: its key, the first 80 bits
 * of a hash of its id in base32, the same every time, so its address
 * needs nothing stored to be known; `draft-` before it for its draft's,
 * `picture-` for its card picture's. Nothing of the App but its id goes
 * in, and the id can't be read back out.
 */
export const appLabel = async (
  app: string,
  kind: AppAddressKind
): Promise<string> => {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`grasp app address\n${app}`)
  );
  const key = toBase32(new Uint8Array(hash, 0, keyBytes));
  return `${kindMarks[kind]}${key}`;
};

/** The origin of the App whose label is `label`, under `appsOrigin`. */
export const appOriginOf = (appsOrigin: string, label: string): string =>
  appsOrigin.replace("*", label);

/**
 * The Content Security Policy source that matches every App's address
 * under `appsOrigin`: `https://*.graspusercontent.com` for
 * `https://*-acme.graspusercontent.com` (a source's `*` takes a whole
 * label), or undefined when it isn't one core takes.
 */
export const appsFrameSource = (appsOrigin: string): string | undefined => {
  const parts = partsOf(appsOrigin);
  return parts === undefined
    ? undefined
    : `${parts.scheme}://*${parts.domain}${parts.port}`;
};

/**
 * The domain every App's address under `appsOrigin` is below:
 * `graspusercontent.com` for `https://*-acme.graspusercontent.com`, or
 * undefined when it isn't one core takes.
 */
const appsDomainOf = (appsOrigin: string): string | undefined =>
  partsOf(appsOrigin)?.domain.slice(1);

/** `host`'s last two labels: `example.com` of `apps.example.com`. */
const lastTwoLabels = (host: string): string =>
  host.split(".").slice(-2).join(".");

/**
 * Whether the Apps' addresses under `appsOrigin` look to share a site
 * with Grasp's own host name, `grasp`: their last two labels the same, as
 * a registrable domain's are (`grasp.example.com` and
 * `*.apps.example.com`). A guess with no list of public suffixes, for a
 * warning alone: never a decision anything rests on. Under a suffix of
 * two labels (`co.uk`), two names of different owners look the same, and
 * the warning shows where it needn't: kept so, as simple. Set up so, an App's
 * frame and Grasp's page are of one site to the browser, which keeps them
 * less apart than Grasp's hosted domains, which are two.
 */
export const appsShareSiteWith = (
  appsOrigin: string,
  grasp: string
): boolean => {
  const domain = appsDomainOf(appsOrigin);
  if (domain === undefined) {
    return false;
  }
  return (
    grasp.split(".").length >= 2 &&
    lastTwoLabels(domain) === lastTwoLabels(grasp)
  );
};

/**
 * Whether `host` (a URL's `host`) is on or under the domain every App's
 * address under `appsOrigin` is below, whatever its port, trailing dots
 * or a label taken away or added: `graspusercontent.com` and anything
 * below it for `https://*-acme.graspusercontent.com`. Everything there is
 * the Apps' (core's apps/pages/address-route.ts), which answers only an App's
 * exact address; nothing there reaches Grasp's own routes. Which App, if any,
 * only core's table says.
 */
export const isUnderAppsDomain = (
  appsOrigin: string,
  host: string
): boolean => {
  const domain = appsDomainOf(appsOrigin);
  const hostname = host
    .toLowerCase()
    .replace(/:\d*$/u, "")
    .replace(/\.+$/u, "");
  return (
    domain !== undefined &&
    (hostname === domain || hostname.endsWith(`.${domain}`))
  );
};

/**
 * The client whose core answers the hosted App label `label`: what follows
 * the App's key (`appLabel`), of any kind, as the deployer's
 * `APPS_ORIGIN` puts it (`*-<client id>`). Undefined for any other label.
 * Only the router reads this, to find the core; core finds the App by the
 * whole host.
 */
export const clientOfAppLabel = (label: string): string | undefined =>
  /^(?:draft-|picture-)?[a-z2-7]{16}-(?<client>[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/u.exec(
    label
  )?.groups?.client;
