// Which page an address is at, decided one way everywhere: the frontend's
// boot and preload scripts (apps/web boot-preload.ts, locale-preload.ts,
// main.tsx, page-parts.ts) and core's headers for the page
// (content-security-policy.ts, apps/core http/frontend.ts). Imports nothing:
// the frontend's entry, which every page loads, reads it.

/**
 * The interviews' page, where an interview's mail leads and the signed-in
 * account's own interview opens (@grasp-os/shared/interview-links).
 */
export const interviewPagePath = "/interviews";

/**
 * The key of the page in `paths` that `pathname` is at or under, as the
 * router matches an address: whatever the case of either, with or without
 * a trailing slash (the root, `/`, holds every address). Self-contained,
 * using nothing but its arguments: the web's preload scripts write its
 * source into the page, so they decide alike.
 */
export const pageAt = (
  pathname: string,
  paths: Readonly<Record<string, string>>
): string | undefined => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- inside, as its source is written into the page whole
  const normal = (path: string): string =>
    path.toLowerCase().replace(/\/+$/u, "");
  const address = normal(pathname);
  return Object.keys(paths).find((page) => {
    const path = paths[page];
    if (path === undefined) {
      return false;
    }
    const own = normal(path);
    return address === own || address.startsWith(`${own}/`);
  });
};

/** Whether `pathname` is at or under the interviews' page (`pageAt`), as the web boots it. */
export const isInterviewPagePath = (pathname: string): boolean =>
  pageAt(pathname, { interview: interviewPagePath }) !== undefined;
