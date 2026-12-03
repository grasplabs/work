import {
  accountAddressesMethod,
  providerReasonIn,
} from "@grasp-os/runtime/connector";
import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import { nativeConnector } from "./bundled-connectors.ts";
import { addressesServer } from "./connectors.ts";
import { McpError } from "./mcp.ts";
import type { TokenSet } from "./oauth-client.ts";
import { bearer } from "./providers.ts";
import type { OAuthProviderConfig } from "./providers.ts";

// A connected account's addresses besides its sign-in name, two lists,
// which core uses when it decides whether mail is a workflow run's own
// (core's workflows/mail-stamps.ts): those its mailbox receives mail at,
// which count as its own mailbox and as its senders, and those it may
// only send as, which count as its senders only. Read once, as the
// connection is made or made again, with the token just issued, by the
// reader its connector's sign-in declares (runtime/connector's
// `AddressesDeclaration`), in an isolate of that connector: which of the
// vendor's addresses count (only those it verified, say) is the
// connector's to say. Only a connector of this release declares one, a
// connector added from a URL never: mail stamps count mail at these
// addresses as the run's own.
//
// The reader sends only the reads it declares, to the hosts the
// credential goes to, and reads a small answer of each (connectors.ts
// `addressesServer`). What it answers is held to addresses here: each a
// valid one, in lower case, each list bounded, so no account can bloat
// every answer that carries it. A read that fails is logged and changes
// nothing: the connection is made all the same, a reconnected one keeps
// the lists it had, and a new one has none (null: never read), so mail to
// an alias is mail like any other, as before.

/** Most addresses kept for one account, in each list. */
export const accountAddressesMax = 50;

const address = z.email().max(256);

/**
 * Most entries a reader's answer may list in each list, before its
 * addresses are checked and the most kept are taken: an answer with more
 * is no answer.
 */
const answerEntriesMax = 1000;

/** A reader's answer, before its addresses are checked. */
const answerSchema = z.strictObject({
  receives: z.array(z.string().max(1024)).max(answerEntriesMax),
  sends: z.array(z.string().max(1024)).max(answerEntriesMax),
});

/** An account's addresses: those it receives mail at, those it sends as. */
export interface AccountAddresses {
  receives: string[];
  sends: string[];
}

/** `listed`'s addresses: lower case, each once, at most the most kept. */
const addressesIn = (listed: readonly string[]): string[] => {
  const valid = listed.flatMap((each) => {
    const parsed = address.safeParse(each.trim());
    return parsed.success ? [parsed.data.toLowerCase()] : [];
  });
  return [...new Set(valid)].slice(0, accountAddressesMax);
};

/** A reader's refusal when the provider refused the token (401 or 403). */
const tokenRefusedSchema = z.object({ code: z.literal("access_denied") });

/**
 * The addresses of the account `tokens` were just issued for, as the
 * reader `provider`'s connector declares reads them: those it receives
 * mail at and those it sends as. Undefined where it declares none, and
 * when the read fails, so a reconnect keeps what was read before and a
 * new connection records that nothing was read; `"refused"` when the
 * provider refused the token just issued, which no sign-in again fixes.
 */
export const accountAddressesOf = async (
  env: Env,
  provider: OAuthProviderConfig,
  { accessToken, hosts = {} }: Pick<TokenSet, "accessToken" | "hosts">
): Promise<AccountAddresses | "refused" | undefined> => {
  // The release's own connector for the provider, never one added from a
  // URL (`provider.connector`), and only one whose connections are this
  // provider's: a config that signs in as another's, with its server, has
  // a token of its own that the other's reader never gets.
  const connector =
    provider.connector === undefined
      ? nativeConnector(provider.server)
      : undefined;
  const routes = connector?.manifest.addresses?.routes;
  if (
    connector === undefined ||
    connector.manifest.provider !== provider.id ||
    routes === undefined
  ) {
    return undefined;
  }
  try {
    const server = addressesServer(
      env,
      connector,
      routes,
      { ...bearer(accessToken), secret: accessToken },
      hosts
    );
    const { receives, sends } = answerSchema.parse(
      await server.send(accountAddressesMethod, {})
    );
    return { receives: addressesIn(receives), sends: addressesIn(sends) };
  } catch (error) {
    const refusal = error instanceof McpError ? error.refusal?.data : undefined;
    log.warn("connection.addresses_unread", {
      provider: provider.id,
      // Why the provider refused, as the reader's refusal names it.
      reason: providerReasonIn(refusal),
      ...errorFields(error),
    });
    return tokenRefusedSchema.safeParse(refusal).success
      ? "refused"
      : undefined;
  }
};
