import { interviewPagePath, pageAt } from "@grasp-os/shared/page-paths";

/**
 * The pages that load only what they use: someone's interview and the
 * company's setup, the first pages of Grasp most people ever open. Each
 * has its own part of the app's stylesheet and of each language's
 * catalog: the build (lean-parts.ts beside vite.config.ts) works it out
 * from what the page can run, and the app loads the whole as it goes
 * anywhere else (page-parts.ts).
 *
 * `route` is the page's route module in `src/`, and `routes` the route
 * tree main.tsx loads for it (`routesAt`), as the build finds them. The
 * interview's is its own tree: the people who open it are employees, often
 * on a phone, who see nothing of Grasp but this page.
 */
export const leanPages = {
  interview: {
    path: interviewPagePath,
    route: "interview/route.tsx",
    routes: "interview-routes.tsx",
  },
  setup: {
    path: "/setup",
    route: "routes/setup.tsx",
    routes: "app-routes.tsx",
  },
} as const;

export type LeanPage = keyof typeof leanPages;

/** The part of the stylesheet and catalogs a page loads. */
export type Part = LeanPage | "whole";

export const isLeanPage = (value: string): value is LeanPage =>
  Object.hasOwn(leanPages, value);

/** Each lean page's path. */
export const leanPaths: Readonly<Record<LeanPage, string>> = {
  interview: leanPages.interview.path,
  setup: leanPages.setup.path,
};

/** The part the page at `pathname` loads. */
export const partAt = (pathname: string): Part => {
  const page = pageAt(pathname, leanPaths);
  return page !== undefined && isLeanPage(page) ? page : "whole";
};

/**
 * The route tree main.tsx loads at `pathname`: the interview's own at or
 * under its page, the whole app's everywhere else (boot-preload.ts
 * decides alike, with `pageAt`).
 */
export const routesAt = (pathname: string): "interview" | "app" =>
  partAt(pathname) === "interview" ? "interview" : "app";

/**
 * The meta tag in which a build's index.html names the stylesheet of
 * `part`. The dev server's names none: it links every style.
 */
export const stylesMeta = (part: Part): string => `grasp:styles:${part}`;
