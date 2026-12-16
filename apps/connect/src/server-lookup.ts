import {
  connectionErrors,
  findServerSchema,
  websiteHostOf,
} from "@grasp-os/shared/connect";
import type { ServerSearch } from "@grasp-os/shared/connect";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { recordedHostOf } from "@grasp-os/shared/website";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { parse } from "tldts";

import { recordEvents } from "./audit.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import { builtIns, connectorAt } from "./connector-providers.ts";
import { connectors } from "./db/schema.ts";
import { publicDomainOf } from "./logo-dev.ts";
import { refuseHeld } from "./mcp-connectors.ts";
import { firstSignIn } from "./mcp-discovery.ts";

// An app that isn't in the catalog, looked for by its vendor's website: an
// admin types `acme.com`, and connect asks three usual addresses under that
// domain whether the vendor's MCP server is there. The asking is the check
// a server added by its address gets (mcp-discovery.ts), and what is found
// is added as any other, where everything is checked again.
//
// What can go wrong, and what stops it:
// - A name leads to the wrong company. Grasp never makes a domain of a
//   name: the admin types the website they know, and no search engine,
//   registry or other third party is asked: only DNS, that domain, and the
//   sign-in service a server there names (below).
// - A look-alike or mistyped domain with a working server behind it.
//   Nothing can tell it from a small vendor, so the page leads with the
//   exact address found and says that Grasp hasn't reviewed it, never with
//   the server's own name. A domain spelled with letters outside ASCII is
//   refused, as a Cyrillic letter passes for a Latin one: the page shows its
//   `xn--` form, and its server can still be added by its address.
// - The typed text is no company's domain: an IP address in any spelling,
//   `localhost`, a name of one label or of a private network, one that
//   carries an address (`10.0.0.1.nip.io`), a public suffix, or anything
//   beside a host (credentials, a port, a path, a query, a fragment). Each
//   is refused before a request goes out (`websiteHostOf`,
//   `vendorDomainOf`).
// - Shared hosting: anyone may have `acme.vercel.app`, and `mcp.` before it
//   proves nothing. A host under a private suffix of the Public Suffix List
//   is refused, and so is any name the list doesn't positively put under a
//   public suffix of its ICANN section, or one with an empty label (two dots
//   at its end), which the list can't read. Left: a host the list doesn't
//   have.
// - A public domain whose `mcp.` leads inside a network (SSRF). Each
//   address's name is resolved and held to public addresses before it is
//   asked anything; one that isn't public is passed over. A name rebound
//   after that is stopped by the network connect's requests leave through,
//   as for every server (mcp-discovery.ts).
// - The domain leads connect elsewhere. No redirect is followed, and what
//   the server says of itself is read from its own origin alone. One other
//   host may be asked, as when a server is added: the sign-in service it
//   names (its issuer), often on another domain, for that service's own
//   metadata. Only over HTTPS, at a name that resolves to public addresses,
//   with no redirect followed, its answer capped, within the same deadline,
//   with nothing of the person or the company, and believed only if it names
//   itself that issuer. The addresses it lists for signing in must be public
//   names as well, and are asked nothing.
// - A host that answers 401 to everything passes for a server. It is one
//   only when its metadata names that exact address as its resource. An
//   address an admin typed may name a parent of it (mcp-discovery.ts); one
//   guessed here may not, as a host that names itself whole says nothing of
//   which of its paths has the server, or whether it is an MCP server at
//   all. Such a vendor isn't found here, and is added by its address.
// - Connect as a scanner. Only an admin may ask, checked in core and again
//   here; they choose a domain, never a host, port or path; the addresses
//   are three, asked in turn within one deadline, each answer capped. The
//   answer is the server or none: not which address failed, or why. Each
//   search, and each one refused, is in the audit log with who asked, the
//   domain and the address found, and no word of the server's own.
// - A secret pasted into the field stays in the audit log for good: a key
//   or a token reads as a host. An event has only the domain, by the Public
//   Suffix List, or the IP address typed, and of any other text nothing
//   (`recordedHostOf`).
// - A second entry for a vendor Grasp has. A connector on the same domain,
//   a built-in or one added before, is named instead, with no request sent.
// - A forgotten `mcp.` record someone else took over. Left: the server then
//   is under the vendor's domain, and Grasp can't tell. The page shows
//   where people sign in, and every tool starts off.
// - Something that only reads a page or a link starts a search, or the
//   chat's agent does. It starts with the admin's press alone: no address
//   of the page does it, and no tool of the agent's has it.

/**
 * The domain a company registered that `host` is under, or undefined where
 * it is no company's own: not a public name (`publicDomainOf`), one with an
 * empty label, a public suffix or a name its host's customers share (the
 * Public Suffix List, its private section too), one with an underscore,
 * which no one can register (RFC 1123 §2.1), or one in punycode, which may
 * look like another. Only what the list positively has as a public
 * domain passes: it answers for a name it can't read as well.
 */
const vendorDomainOf = (host: string): string | undefined => {
  // As the list has names: without the dot that may end one (RFC 1034 §3.1).
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  const url = name.split(".").includes("")
    ? null
    : URL.parse(`https://${name}/`);
  const domain = url === null ? undefined : publicDomainOf(url);
  const listed = parse(name, {
    allowPrivateDomains: true,
    extractHostname: false,
  });
  return domain !== undefined &&
    listed.domain === domain &&
    listed.isIcann === true &&
    listed.isPrivate === false &&
    !domain.includes("_") &&
    !domain.split(".").some((label) => label.startsWith("xn--"))
    ? domain
    : undefined;
};

/** Where vendors usually have their MCP server, under their `domain`. */
const usualAddresses = (domain: string): URL[] =>
  [
    `https://mcp.${domain}/mcp`,
    `https://mcp.${domain}/`,
    `https://api.${domain}/mcp`,
  ].map((address) => new URL(address));

/**
 * The connector whose server is under `domain`, if there is one, as the
 * catalog names it: a built-in of this release, else the first one added.
 */
const connectorUnder = async (
  db: D1Database,
  domain: string
): ReturnType<typeof connectorAt> => {
  const added = await drizzle(db)
    .select({ url: connectors.url })
    .from(connectors)
    .orderBy(asc(connectors.createdAt), asc(connectors.id));
  const held = [...builtIns().map(({ mcp }) => mcp), ...added].find(
    ({ url }) => vendorDomainOf(new URL(url).hostname) === domain
  );
  return held === undefined ? undefined : await connectorAt(db, held.url);
};

/**
 * The MCP server of the app whose website an admin typed, at one of its
 * domain's usual addresses (`ConnectApi.findServer`). Refused where the
 * website isn't a company's own domain, and where a connector is on that
 * domain already. Nothing is registered or kept but its event.
 */
export const findServer = async (
  env: Env,
  request: unknown
): Promise<ServerSearch> => {
  const { person, website } = connectionErrors.parse(
    "connection.invalid",
    findServerSchema,
    request
  );
  const domain = vendorDomainOf(websiteHostOf(website) ?? "");
  let found: ServerSearch["found"];
  try {
    if (!isAdmin(person.role)) {
      throw roleErrors.create("role.forbidden");
    }
    if (domain === undefined) {
      throw connectionErrors.create("connection.website_refused");
    }
    refuseHeld(await connectorUnder(env.DB, domain));
    found = (await firstSignIn(usualAddresses(domain))) ?? null;
  } catch (error) {
    const host = recordedHostOf(website);
    await auditRefusal(env, person, "connector.looked_up", {
      ...(host !== undefined && { host }),
      outcome: "refused",
      reason:
        roleErrors.codeOf(error) ??
        connectionErrors.codeOf(error) ??
        "internal",
    });
    throw error;
  }
  await recordEvents(env, [
    connectionEvent(person, "connector.looked_up", undefined, {
      host: domain,
      ...(found !== null && { server: found.url, signIn: found.signIn }),
      outcome: found === null ? "none" : "found",
    }),
  ]);
  return { domain, found };
};
