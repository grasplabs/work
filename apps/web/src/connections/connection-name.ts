import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";

// How a page names a connection for whoever grants access to it: by its
// integration, as the catalog names it, and its account. The same address
// often signs in to several integrations, so the account alone can't tell
// the company's Gmail from its HubSpot. One naming for the builder's
// access dialog (apps/app-access-requests.tsx) and the admin's Inbox
// (activity/pending.tsx).

/**
 * The integrations' names by provider ID, as `entries` (the catalog's,
 * native first) list them: the first entry of an ID names it.
 */
export const integrationNames = (
  entries: readonly Pick<OfferedCatalog["entries"][number], "id" | "name">[]
): ReadonlyMap<string, string> => {
  const names = new Map<string, string>();
  for (const { id, name } of entries) {
    if (!names.has(id)) {
      names.set(id, name);
    }
  }
  return names;
};

/**
 * A connection by its integration and its account ("Gmail · sales@acme.com"),
 * or by its integration alone where it has no account name.
 */
export const connectionName = (
  integration: string,
  account: string | null
): string =>
  account === null || account.trim() === ""
    ? integration
    : `${integration} · ${account}`;
