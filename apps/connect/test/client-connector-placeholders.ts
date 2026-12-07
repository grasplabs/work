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
