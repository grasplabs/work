import { isBrand } from "./brands.ts";

// The logos the web app ships: each built-in's that serves its vendor's MCP
// server, as a file named by the connector's id in `built-in-logos/`. The
// vendor's own website gave it once, to a person running
// scripts/built-in-logos.ts, so showing one asks nobody outside the
// deployment. A built-in without a file shows its first letter.

const files = import.meta.glob<string>("./built-in-logos/*", {
  eager: true,
  import: "default",
  query: "?url&no-inline",
});

/** Each saved logo's address, by its connector's id: its file's name without the ending. */
const saved: ReadonlyMap<string, string> = new Map(
  Object.entries(files).map(([file, url]) => [
    file.slice(file.lastIndexOf("/") + 1, file.lastIndexOf(".")),
    url,
  ])
);

/**
 * The picture to show for the connector `id`: none where the product draws
 * its mark itself (brands.ts); else the one the web app ships; else the one
 * core serves, `served` (`CatalogEntry.logo`), as it does for a connector
 * made from a URL. With none of them, its first letter stands in.
 */
export const logoOf = (id: string, served: string | null): string | null =>
  isBrand(id) ? null : (saved.get(id) ?? served);
