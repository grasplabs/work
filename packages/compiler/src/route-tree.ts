import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  Generator,
  getConfig,
  inferFullPath,
  removeTrailingSlash,
} from "@tanstack/router-generator";
import type { RouteNode } from "@tanstack/router-generator";

import { errorDiagnostic } from "./diagnostic.ts";
import type { Diagnostic } from "./diagnostic.ts";
import { isPageFile, pagesFolder, rootPage, routeTreePath } from "./inputs.ts";
import { parsed } from "./syntax.ts";

// An App's pages are TanStack Router file routes under `src/routes/`
// (`index.tsx` is `/`, `tasks.$taskId.tsx` is `/tasks/$taskId`,
// `__root.tsx` the layout around them), and their route tree is what
// TanStack's own generator makes of them, unchanged: the files go into
// the isolate's in-memory `node:fs`, where the generator crawls them as it
// would a disk, and the tree it writes is read back. Nothing of ours
// decides what a file's route is.

/**
 * The route tree of an App's pages, as far as there is one: the generated
 * module, and what is wrong with it, which fails the build beside whatever
 * else its files' checks find.
 */
export interface RouteTree {
  /** The generated module, `src/routeTree.gen.ts`; none if the generator refused. */
  source: string | undefined;
  /**
   * The route files as the generator left them: it writes each one's
   * `createFileRoute("…")` path as its file names it, as TanStack's own
   * plugin does in a project, so the build compiles what the tree routes.
   */
  routes: Record<string, string>;
  /**
   * Each page's address, as the generator names its route (`pagesOf`), in
   * order, `/` first: none if the generator refused.
   */
  pages: string[];
  diagnostics: Diagnostic[];
}

/**
 * What the generated tree ends with: the router's type for the App's
 * code, so `Link`, `useNavigate` and `Route.useParams()` are typed by its
 * routes, as an App's `main.tsx` would register it.
 */
const registerRouter = [
  'import type { Router } from "@tanstack/react-router";',
  'declare module "@tanstack/react-router" {',
  "  interface Register {",
  "    router: Router<typeof routeTree>;",
  "  }",
  "}",
];

/** What the generator threw, without its temporary directory, at the file it names. */
const generatorProblem = (error: unknown, root: string): Diagnostic => {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).replaceAll(`${root}/`, "");
  const file = /(?<file>src\/routes\/\S+\.tsx?)/u.exec(message)?.groups?.file;
  return errorDiagnostic("routes", message, file === undefined ? {} : { file });
};

/**
 * The address of each of `nodes`, the routes the generator placed, as it
 * names its full path (`inferFullPath`), without the slash an index's
 * ends with, as a link to it is written: a file's own route, and a
 * directory's (`orders/route.tsx`, `layout`), the page at its path, listed
 * once beside an `index.tsx` of the same. Never the root, a pathless
 * layout (`_auth.tsx`, whose pages are at their own paths), or a node that
 * is no route of its own (a lazy, loader or component file).
 */
const pagesOf = (nodes: readonly RouteNode[]): string[] =>
  [
    ...new Set(
      nodes
        .filter(
          ({ _fsRouteType: type, isNonPath }) =>
            (type === "static" || type === "layout") && isNonPath !== true
        )
        .map((node) => removeTrailingSlash(inferFullPath(node)) || "/")
    ),
  ].toSorted();

/**
 * The route tree of `files`' pages (`src/routes/**`), as TanStack's
 * generator makes it, the address of each page in it, and why the
 * generator refused them or a page exports no route.
 */
export const routeTree = async (
  files: Readonly<Record<string, string>>
): Promise<RouteTree> => {
  // A file that doesn't parse is left to its compile, which says where,
  // rather than failing the generator for every page.
  const routes = Object.entries(files).filter(
    ([file, source]) =>
      file.startsWith(pagesFolder) && parsed(file, source) !== undefined
  );
  // Named with `/`, on Windows too, as the generator names the files it
  // reads, so its messages are said without it (`generatorProblem`).
  const root = path
    .join(tmpdir(), `routes-${crypto.randomUUID()}`)
    .split(path.sep)
    .join("/");
  let nodes: RouteNode[] = [];
  try {
    for (const [file, source] of routes) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
    // A config of ours alone: `getConfig` reads a `tsr.config.json` from
    // the directory it is given, and none is ever written there.
    const config = getConfig(
      {
        target: "react",
        routesDirectory: path.join(root, pagesFolder),
        generatedRouteTree: path.join(root, routeTreePath),
        enableRouteTreeFormatting: false,
        disableLogging: true,
        routeTreeFileFooter: registerRouter,
        tmpDir: path.join(root, ".tanstack"),
        plugins: [
          {
            name: "grasp-pages",
            onRouteTreeChanged: ({ routeNodes }) => {
              nodes = routeNodes;
            },
          },
        ],
      },
      path.join(root, "config")
    );
    try {
      await new Generator({ config, root }).run();
    } catch (error) {
      return {
        source: undefined,
        routes: {},
        pages: [],
        diagnostics: [generatorProblem(error, root)],
      };
    }
    const source = readFileSync(path.join(root, routeTreePath), "utf-8");
    const rewritten = Object.fromEntries(
      routes.map(([file]) => [
        file,
        readFileSync(path.join(root, file), "utf-8"),
      ])
    );
    // A file the generator left out of the tree exports no route: TanStack
    // passes over it without a word, so it is said here, where the App's
    // author finds out why the page doesn't show.
    const placed = new Set(
      nodes.map(({ filePath }) => `${pagesFolder}${filePath}`)
    );
    const errors: Diagnostic[] = routes
      .filter(
        ([file]) =>
          isPageFile(file) &&
          file !== rootPage &&
          !placed.has(file) &&
          !file.split("/").some((segment) => segment.startsWith("-"))
      )
      .map(([file]) =>
        errorDiagnostic(
          "routes",
          'A page exports its route: `export const Route = createFileRoute("/path")({ component })`.',
          { file }
        )
      );
    return {
      source,
      routes: rewritten,
      pages: pagesOf(nodes),
      diagnostics: errors,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
