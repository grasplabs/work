import { isBrand, suiteByServer } from "./brands.ts";

// Vite imports only the images. Connector code never runs in the browser.
const files = import.meta.glob<string>(
  "../../../../packages/connectors/*/logo.png",
  {
    eager: true,
    import: "default",
    query: "?url&no-inline",
  }
);

const logos = new Map<string, string>();
for (const [file, url] of Object.entries(files)) {
  const id = file.split("/").at(-2);
  if (id !== undefined) {
    logos.set(suiteByServer.get(id)?.provider ?? id, url);
  }
}

/** A built-in's local image, a drawn product mark, or a logo served by Core. */
export const logoOf = (id: string, served: string | null): string | null =>
  logos.get(id) ?? (isBrand(id) ? null : served);
