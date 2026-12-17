import { isBrand, suiteByServer } from "./brands.ts";

// Vite ships only the assets. The browser never loads connector code or
// asks a third party for a built-in's logo.
type LogoFiles = Readonly<Record<string, string>>;

const catalogId = (id: string): string => suiteByServer.get(id)?.provider ?? id;

/** Index downloaded icons and connector-local overrides by their catalog IDs. */
export const savedLogos = (
  cached: LogoFiles,
  overrides: LogoFiles
): ReadonlyMap<string, string> => {
  const logos = new Map<string, string>();
  for (const [file, url] of Object.entries(cached)) {
    const id = file.slice(file.lastIndexOf("/") + 1, file.lastIndexOf("."));
    const provider = catalogId(id);
    if (!isBrand(provider)) {
      logos.set(provider, url);
    }
  }
  for (const [file, url] of Object.entries(overrides)) {
    const id = file.split("/").at(-2);
    if (id !== undefined) {
      logos.set(catalogId(id), url);
    }
  }
  return logos;
};

const saved = savedLogos(
  import.meta.glob<string>("./built-in-logos/*.png", {
    eager: true,
    import: "default",
    query: "?url&no-inline",
  }),
  import.meta.glob<string>("../../../../packages/connectors/*/logo.png", {
    eager: true,
    import: "default",
    query: "?url&no-inline",
  })
);

/** A local override wins, then a drawn mark, the cached logo and finally one served by core. */
export const logoOf = (id: string, served: string | null): string | null =>
  saved.get(id) ?? (isBrand(id) ? null : served);
