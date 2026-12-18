/// <reference types="vite-plus/client" />
import type { defineConnector } from "@grasp-os/sdk/connector";

// Read the SDK entries independently of the bundled catalog in integration tests.
const entries = import.meta.glob<ReturnType<typeof defineConnector>>(
  "./*/index.ts",
  {
    import: "default",
    eager: true,
  }
);

export const vendorServers = Object.values(entries)
  .flatMap(({ manifest }) => {
    const { name, title, catalog, mcp } = manifest;
    if (!mcp) {
      return [];
    }
    if (title === undefined || !catalog) {
      throw new Error(`Incomplete catalog entry for ${name}`);
    }
    return [{ name, title, catalog, mcp }];
  })
  .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
