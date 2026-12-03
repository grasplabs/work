// What the tests read of an approved graph's build (packages/build.ts):
// each entry the App takes is a module of its own on its package's
// module, which holds the package's code.

/**
 * The code a build loads for `entry`: its module, and the package files
 * it imports (`chunks`, by file; an entry file its package's one module
 * holds, as that module, `aliases`), through those they import in turn.
 */
export const codeOf = (
  {
    modules,
    chunks,
    aliases,
  }: {
    modules: Readonly<Record<string, string>>;
    chunks: Readonly<Record<string, string>>;
    aliases: Readonly<Record<string, string>>;
  },
  entry: string
): string => {
  const reached = new Set<string>();
  const visit = (code: string): string =>
    [...code.matchAll(/"\.\/(?<file>~[A-Z0-9]+\.js)"/gu)]
      .map(({ groups }) => {
        const file = groups?.file ?? "";
        return Object.hasOwn(aliases, file) ? (aliases[file] ?? file) : file;
      })
      .filter((file) => !reached.has(file) && Object.hasOwn(chunks, file))
      .map((file) => {
        reached.add(file);
        const text = chunks[file] ?? "";
        return `${text}\n${visit(text)}`;
      })
      .join("\n");
  const module = Object.hasOwn(modules, entry) ? (modules[entry] ?? "") : "";
  return `${module}\n${visit(module)}`;
};
