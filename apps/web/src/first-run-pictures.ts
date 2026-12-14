// The first runs' rendered pictures (first-run-pictures/), which Vite names
// by their content's hash under /assets/, as it names the build's other
// files: core lets a browser keep those for a year (apps/core/src/frontend.ts),
// so a second visit asks for none of them. A file in public/ keeps its own
// name, which core can't let a browser keep: each visit asked again for
// every piece before drawing it.

/** Each picture's address in `pictures` (an `import.meta.glob` of one folder's), by its file's name. */
export const pictureIn = (
  pictures: Record<string, string>,
  name: string
): string => {
  const suffix = `/${name}.webp`;
  const found = Object.entries(pictures).find(([path]) =>
    path.endsWith(suffix)
  );
  if (found === undefined) {
    throw new Error(`No first-run picture ${name}`);
  }
  return found[1];
};
