// Compile-time guarantees of `defineConnector`'s `mcp`: a server signed in
// to with Grasp's own app names its vendor's sign-in beside it, one with a
// company's client may, and no other does, so a connector's author learns of a missing or stray pin as
// they write it. Type-checked by `vp check`, never run: every
// `@ts-expect-error` must stay an error.
import type { McpDeclaration } from "../../src/connector/define.ts";

const url = "https://mcp.tracker.test/mcp";
const oauth = {
  issuer: "https://auth.tracker.test",
  authorizationEndpoint: "https://auth.tracker.test/authorize",
  tokenEndpoint: "https://auth.tracker.test/token",
};

export const taken: McpDeclaration[] = [
  { url, registration: "grasp", oauth },
  { url, registration: "dcr" },
  { url, registration: "client" },
  { url, registration: "client", oauth },
  { url, registration: { header: "x-api-key" }, network: "company" },
];

// @ts-expect-error -- Grasp's app without the vendor's sign-in pinned
export const unpinned: McpDeclaration = { url, registration: "grasp" };

// @ts-expect-error -- a pin with a client the server registers
export const pinnedDcr: McpDeclaration = { url, registration: "dcr", oauth };

// @ts-expect-error -- a pin with a key each person types
export const pinnedKey: McpDeclaration = {
  url,
  registration: { header: "x-api-key" },
  oauth,
};
