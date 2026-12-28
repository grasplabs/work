// Paths of a draft's files that can't all exist on one disk, which App
// and client connector drafts both refuse.

/**
 * Why `paths` can't all exist on a disk: a file and a folder of the same
 * name (`a` and `a/b.ts`), or names of files or folders that differ only
 * in case (`App.ts` and `apps/app.ts`, `components/` and `Components/`), which
 * a case-insensitive file system, and whoever reads the code, can't tell
 * apart. Only collisions with a path of `added` count, so files that
 * already collide can still be changed, and fixed. One issue each, as
 * `path: why`.
 */
export const pathCollisions = (
  paths: Iterable<string>,
  added: ReadonlySet<string>
): string[] => {
  // Every name a path takes, as a file or a folder, by its lowercase form:
  // the first spelling, and the path that took it. Paths that were there
  // before come first, so a clash names the one the write adds.
  const taken = new Map<
    string,
    { spelling: string; file: boolean; path: string }
  >();
  const issues = new Set<string>();
  const ordered = [...paths].toSorted(
    (a, b) => Number(added.has(a)) - Number(added.has(b)) || (a < b ? -1 : 1)
  );
  for (const path of ordered) {
    const segments = path.split("/");
    for (let depth = 1; depth <= segments.length; depth += 1) {
      const spelling = segments.slice(0, depth).join("/");
      const file = depth === segments.length;
      const first = taken.get(spelling.toLowerCase());
      if (first === undefined) {
        taken.set(spelling.toLowerCase(), { spelling, file, path });
      } else if (
        (first.spelling !== spelling || first.file || file) &&
        added.has(path)
      ) {
        issues.add(
          first.file === file
            ? `${path}: Differs only in case from ${first.path}`
            : `${path}: A file and a folder of the same name, with ${first.path}`
        );
      }
    }
  }
  return [...issues];
};
