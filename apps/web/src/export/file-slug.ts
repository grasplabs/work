/**
 * A file's name, without its extension, for what `title` names: its
 * letters and digits without accents, joined by dashes, cut to a sensible
 * length; `fallback` when it has none.
 */
export const fileSlug = (title: string, fallback: string): string =>
  title
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .slice(0, 60)
    .replace(/-$/u, "") || fallback;
