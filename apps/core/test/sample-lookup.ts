import { z } from "zod";

import { providers } from "./mail-connection.ts";
import { sampleLookupControlUrl } from "./sample-lookup-fake.ts";
import type { signedInApi } from "./sign-in.ts";

// Connect's sample vendor whose every tool costs money (its test/fixtures),
// as core's tests connect to it and read what it was asked.

/** `person`'s new connection of `scope` to the sample vendor: its ID. */
export const paidSearches = async (
  person: Awaited<ReturnType<typeof signedInApi>>,
  scope: "personal" | "shared"
): Promise<string> => {
  const { url } = await person.api.connections.connectWithKey({
    source: "connector",
    provider: "sample-lookup",
    scope,
    key: `key-${crypto.randomUUID()}`,
    returnTo: "/connectors/connector:sample-lookup",
  });
  return new URL(url).searchParams.get("connection") ?? "";
};

/** Each search of `marker`'s the sample vendor was sent, oldest first. */
export const searchedFor = async (marker: string): Promise<string[]> => {
  const answer = await providers().fetch(sampleLookupControlUrl);
  return z
    .array(z.string())
    .parse(await answer.json())
    .filter((query) => query.startsWith(marker));
};
