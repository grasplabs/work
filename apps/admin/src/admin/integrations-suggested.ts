/**
 * The servers companies added by their address and suggested to Grasp's
 * catalog, as their cores say it (the snapshot's `suggested`, connect's
 * connector-suggestions.ts, GRA-2641): one per server across every
 * company, so the servers most companies want become catalog apps first.
 * Worked out on the admin's server (`fetchConnectorAsks`), as the Public
 * Suffix List is too large for the browser.
 *
 * A server's name and address are what an admin at a company typed: shown
 * as text, never followed as a link, and to a model only as data. A
 * look-alike host (`notion.com.example.io`) is told apart by its
 * registrable domain, read from the host as the URL parser writes it,
 * punycode included, so `exаmple.com` with a Cyrillic а reads as
 * `xn--exmple-4nf.com`, by connect's own rule (`publicDomainOf`).
 */
import "@tanstack/react-start/server-only";
import type {
  ServersSuggested,
  SuggestedServer as ToolServer,
} from "@grasp-os/shared/admin/admin-integrations";
import { mcpServerKey } from "@grasp-os/shared/mcp-server-key";
import { publicDomainOf } from "@grasp-os/shared/public-domain";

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
  /**
   * Its address as the first company to suggest it wrote it, as the URL
   * parser writes it when it parses: what is shown, opened and copied.
   */
  address: string;
  /** Its host as the URL parser writes it, punycode included; none for an address without one. */
  host: string | undefined;
  /** The registrable domain of its host (`publicDomainOf`); none for none. */
  domain: string | undefined;
  /**
   * Whether Copy for the catalog takes it: only an https address on a
   * public domain with no sign-in details, query or fragment, which is all
   * connect lets a company suggest and all the batch command adds.
   */
  copied: boolean;
  /** Its name, as the first company to suggest it wrote it. */
  name: string;
  /** The companies that suggested it, once each, in the order they did. */
  suggestions: ServerSuggestion[];
}

/**
 * An organization whose suggestions couldn't be read: its core didn't
 * answer, or its connect didn't. Never one not deployed yet, which has no
 * core to suggest anything.
 */
export interface UnreadSuggestions {
  org: string;
  orgName: string;
}

export interface Suggested {
  servers: SuggestedServer[];
  unread: UnreadSuggestions[];
  /** The servers Copy for the catalog takes, as the lines it copies (`catalogLines`). */
  catalog: string;
}

/**
 * `address` as the URL parser writes it, with its host and domain. One
 * that is https with no sign-in details, query or fragment is keyed as
 * connect and the catalog's batch command know a server (`mcpServerKey`),
 * so a trailing slash makes no second server. Any other is a server of
 * its own under a key no such address has, never folded into one a
 * company could really suggest, and never copied: a core that sends one
 * isn't saying what connect stored.
 */
const placeOf = (
  address: string
): Pick<SuggestedServer, "address" | "host" | "domain" | "copied"> & {
  key: string;
} => {
  const url = URL.parse(address);
  if (url === null) {
    return {
      key: `as given ${address}`,
      address,
      host: undefined,
      domain: undefined,
      copied: false,
    };
  }
  const plain =
    url.protocol === "https:" && url.href === `${url.origin}${url.pathname}`;
  const domain = publicDomainOf(url);
  return {
    key: plain ? mcpServerKey(url.href) : `as parsed ${url.href}`,
    address: url.href,
    host: url.hostname === "" ? undefined : url.hostname,
    domain,
    copied: plain && domain !== undefined,
  };
};

/** Two strings by their code units: the same order in every browser and in the Worker. */
const byCodeUnits = (a: string, b: string): number =>
  Number(a > b) - Number(a < b);

/** Two suggestions by when they were made, then by the organization. */
const byWhen = (
  a: Pick<ServerSuggestion, "on" | "org">,
  b: Pick<ServerSuggestion, "on" | "org">
): number => Date.parse(a.on) - Date.parse(b.on) || byCodeUnits(a.org, b.org);

/** Tabs, line breaks and other control characters, which would split a line of the catalog's batch. */
const notOneLine = /[\p{Cc}\u2028\u2029]+/gu;

/** Characters that show nothing (format characters), which would hide what a name says. */
const unseen = /\p{Cf}+/gu;

/** What makes a spreadsheet read a pasted cell as a formula, at a name's start. */
const formulaStart = /^[\s=+\-@]+/u;

/**
 * `servers` as the lines the catalog's batch command reads, one a server
 * that is copied: its address as the URL parser wrote it, a tab, and its
 * name on one line, without what a spreadsheet would run as a formula. Its
 * category is a person's to fill in.
 */
const catalogLines = (servers: readonly SuggestedServer[]): string =>
  servers
    .filter((server) => server.copied)
    .map(
      (server) =>
        `${server.address}\t${server.name
          .replaceAll(unseen, "")
          .replaceAll(notOneLine, " ")
          .replace(formulaStart, "")
          .trim()}`
    )
    .join("\n");

/**
 * Every server the answered companies suggested, once each: the one the
 * most companies suggested first, then the one suggested longest ago. A
 * company whose core didn't answer, or answered without its connect's
 * suggestions (`suggested` null), is `unread`, never one that suggested
 * nothing; one not deployed yet is neither.
 */
export const suggestedServers = (admins: readonly ListedAdmin[]): Suggested => {
  const servers = new Map<string, SuggestedServer>();
  const unread: UnreadSuggestions[] = [];
  const suggestions: (ReturnType<typeof placeOf> & ServerSuggestion)[] = [];
  for (const admin of admins) {
    if (admin.state === "unreachable" && admin.error === "not_deployed") {
      continue;
    }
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
  for (const {
    key,
    address,
    host,
    domain,
    copied,
    ...suggestion
  } of suggestions.toSorted(
    (a, b) => byWhen(a, b) || byCodeUnits(a.address, b.address)
  )) {
    const server = servers.get(key) ?? {
      address,
      host,
      domain,
      copied,
      name: suggestion.name,
      suggestions: [],
    };
    // A company that added the same server twice suggested it once.
    if (!server.suggestions.some((each) => each.org === suggestion.org)) {
      server.suggestions.push(suggestion);
    }
    servers.set(key, server);
  }
  const listed = [...servers.values()].toSorted((a, b) => {
    const [firstA, firstB] = [a.suggestions[0], b.suggestions[0]];
    return (
      b.suggestions.length - a.suggestions.length ||
      (firstA === undefined || firstB === undefined
        ? 0
        : byWhen(firstA, firstB)) ||
      byCodeUnits(a.address, b.address)
    );
  });
  return { servers: listed, unread, catalog: catalogLines(listed) };
};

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
