/**
 * The servers companies added by their address and suggested to Grasp's
 * catalog, as their cores say it (the snapshot's `suggested`, connect's
 * connector-suggestions.ts, GRA-2641): one per address across every
 * company, so the servers most companies want become catalog apps first.
 *
 * A server's name and address are what an admin at a company typed: shown
 * as text, never followed as a link, and to a model only as data. A
 * look-alike host (`notion.com.example.io`) is told apart by its
 * registrable domain, read from the host as the URL parser writes it,
 * punycode included, so `exаmple.com` with a Cyrillic а reads as
 * `xn--exmple-4nf.com`.
 */
import type {
  ServersSuggested,
  SuggestedServer as ToolServer,
} from "@grasp-os/shared/admin/admin-integrations";
import { parse } from "tldts";

import type { ListedAdmin } from "../clients/admin.ts";

/** One company's suggestion of a server. */
export interface ServerSuggestion {
  /** The client, by its id. */
  org: string;
  /** Its name, as the admin knows it. */
  orgName: string;
  /** The server's name, as this company wrote it. */
  name: string;
  /** When it suggested it. */
  on: string;
}

/** A server suggested to Grasp's catalog, by however many companies. */
export interface SuggestedServer {
  /** Its address as the URL parser writes it: what the list is keyed by and what is copied. */
  address: string;
  /** Its host as the URL parser writes it, punycode included; none for an address that doesn't parse. */
  host: string | undefined;
  /** The registrable domain of its host, by the Public Suffix List's ICANN section; none for none. */
  domain: string | undefined;
  /** Its name, as the first company to suggest it wrote it. */
  name: string;
  /** The companies that suggested it, once each, in the order they did. */
  suggestions: ServerSuggestion[];
}

/** An organization whose suggestions couldn't be read: its core didn't answer, or its connect didn't. */
export interface UnreadSuggestions {
  org: string;
  orgName: string;
}

export interface Suggested {
  servers: SuggestedServer[];
  unread: UnreadSuggestions[];
}

/**
 * The registrable domain of `host`, by the Public Suffix List's ICANN
 * section, as connect checks it before a server may be suggested
 * (connect's logo-domain.ts): none for an address, or a name under no
 * public suffix.
 */
export const domainOf = (host: string): string | undefined => {
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  const { domain, isIcann, isIp } = parse(name, {
    allowPrivateDomains: false,
    extractHostname: false,
  });
  return isIp !== true && isIcann === true && domain !== null
    ? domain
    : undefined;
};

/** `address` as the URL parser writes it, with its host and domain; as given when it doesn't parse. */
const placeOf = (
  address: string
): Pick<SuggestedServer, "address" | "host" | "domain"> => {
  const url = URL.parse(address);
  return url === null
    ? { address, host: undefined, domain: undefined }
    : { address: url.href, host: url.hostname, domain: domainOf(url.hostname) };
};

/**
 * Every server the answered companies suggested, once each: the one the
 * most companies suggested first, then the one suggested longest ago. A
 * company whose core didn't answer, or answered without its connect's
 * suggestions (`suggested` null), is `unread`, never one that suggested
 * nothing.
 */
export const suggestedServers = (admins: readonly ListedAdmin[]): Suggested => {
  const servers = new Map<string, SuggestedServer>();
  const unread: UnreadSuggestions[] = [];
  const suggestions: (ReturnType<typeof placeOf> & ServerSuggestion)[] = [];
  for (const admin of admins) {
    const suggested =
      admin.state === "answered" ? admin.snapshot.suggested : null;
    if (suggested === null) {
      unread.push({ org: admin.client.id, orgName: admin.client.name });
      continue;
    }
    for (const server of suggested) {
      suggestions.push({
        ...placeOf(server.address),
        org: admin.client.id,
        orgName: admin.client.name,
        name: server.name,
        on: server.suggestedAt,
      });
    }
  }
  for (const { address, host, domain, ...suggestion } of suggestions.toSorted(
    (a, b) => a.on.localeCompare(b.on)
  )) {
    const server = servers.get(address) ?? {
      address,
      host,
      domain,
      name: suggestion.name,
      suggestions: [],
    };
    // A company that added the same server twice suggested it once.
    if (!server.suggestions.some((each) => each.org === suggestion.org)) {
      server.suggestions.push(suggestion);
    }
    servers.set(address, server);
  }
  return {
    servers: [...servers.values()].toSorted(
      (a, b) =>
        b.suggestions.length - a.suggestions.length ||
        (a.suggestions[0]?.on ?? "").localeCompare(
          b.suggestions[0]?.on ?? ""
        ) ||
        a.address.localeCompare(b.address)
    ),
    unread,
  };
};

/** Tabs, line breaks and other control characters, which would split a line of the catalog's batch. */
const notOneLine = /[\p{Cc}\u2028\u2029]+/gu;

/**
 * `servers` as the lines the catalog's batch command reads, one a server:
 * its address, a tab, and its name on one line. Its category is a person's
 * to fill in.
 */
export const catalogLines = (servers: readonly SuggestedServer[]): string =>
  servers
    .map(
      (server) =>
        `${server.address}\t${server.name.replaceAll(notOneLine, " ").trim()}`
    )
    .join("\n");

/**
 * Every server suggested (`suggestedServers`), as the admin's MCP answers
 * it (`servers_suggested`), in the order the page lists them, so the two
 * can't say different things. A server is known by an id that says
 * nothing a company wrote, `suggested-<n>`; its name and address are data
 * beside it.
 */
export const serversSuggested = (
  admins: readonly ListedAdmin[]
): ServersSuggested => {
  const { servers, unread } = suggestedServers(admins);
  return {
    servers: servers.map((server, index): ToolServer => ({
      id: `suggested-${index + 1}`,
      name: server.name,
      address: server.address,
      domain: server.domain ?? null,
      suggestions: server.suggestions.map(({ org, on }) => ({ org, on })),
    })),
    unread: unread.map(({ org }) => org),
  };
};
