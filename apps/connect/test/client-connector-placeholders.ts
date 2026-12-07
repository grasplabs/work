/**
 * The ID and title a client's connector is built with for the tests
 * (global-setup.ts `writeClientConnector`), each replaced in its code by
 * what a test proposes (client-connectors.test.ts `clientCode`).
 */
export const clientConnectorPlaceholders = {
  id: `cc_${"f".repeat(32)}`,
  title: "client-connector-title",
} as const;

/** The one host the tests' client connector reaches, with its key. */
export const clientConnectorHost = "api.client-connector.test";

/**
 * What core says a proposed version was built from, in the tests that
 * don't look at it: its draft's revision and source tree's hash.
 */
export const builtFrom = {
  draftRevision: 1,
  sourceTreeSha256: "0".repeat(64),
} as const;
