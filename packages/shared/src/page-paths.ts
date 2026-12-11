// Which page an address is at, decided one way everywhere: the frontend's
// boot and preload scripts (apps/web boot-preload.ts, locale-preload.ts,
// main.tsx, page-parts.ts) and core's headers for the page
// (content-security-policy.ts, apps/core frontend.ts). Imports nothing:
// the frontend's entry, which every page loads, reads it.

/**
 * The interviews' page, where an interview's mail leads and the signed-in
 * account's own interview opens (@grasp-os/shared/interview-links).
 */
export const interviewPagePath = "/interviews";

/**
 * The key of the page in `paths` that `pathname` is at or under, as the
 * router matches an address: whatever its case, with or without a trailing
 * slash. Self-contained, using nothing but its arguments: the web's
 * preload scripts write its source into the page, so they decide alike.
 */
export const pageAt = (
  pathname: string,
  paths: Readonly<Record<string, string>>
): string | undefined => {
  const address = pathname.toLowerCase().replace(/\/+$/u, "");
  return Object.keys(paths).find((page) => {
    const path = paths[page];
    return (
      path !== undefined && (address === path || address.startsWith(`${path}/`))
    );
  });
};

/** Whether `pathname` is at or under the interviews' page (`pageAt`), as the web boots it. */
export const isInterviewPagePath = (pathname: string): boolean =>
  pageAt(pathname, { interview: interviewPagePath }) !== undefined;
