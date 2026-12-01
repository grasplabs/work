/**
 * An App's pages check, in parts: every App's check goes through here,
 * and an App whose check reads at most `partCharacters` is one part, its
 * whole check. A larger one is checked a group of pages at a time, each in a check of its own (core runs each, and keeps
 * each by its own files, so an edit checks again only the parts whose
 * files it changed), so what one check reads follows its part, not the
 * App's size.
 *
 * A part is what TypeScript would read for its pages, as a project
 * reference bounds what one compilation reads: its pages, everything they
 * import (types too, by TypeScript's resolution), and the App's globals
 * (its scripts and every file that declares a module or a global, the
 * route tree among them), which every part needs to type its files as
 * the whole check does. The one file every part shares that would pull
 * in the rest of the App is the route tree: it imports every page for its
 * `Route`, the type `Register` gives every link, `useSearch` and loader.
 * So in a part, a page of another part is its route's declaration alone
 * (`routeStub`): the page's own text without its components and what
 * only they use, so its `Route` is the same type, read from the same
 * code, and its own diagnostics are left to its own part (`unreported`).
 * The files no part's pages reach are checked in parts of their own, by
 * folder, and the App's own declaration files in one of theirs, the one
 * check that checks declaration files (type-check.ts `isAppDeclaration`).
 *
 * Every file of the whole check is checked in a part that reads what
 * the whole check reads for it, so the parts find what the whole check
 * finds, once each where they overlap (checked-build.ts `withTypeCheck`).
 */
import { isRelative, resolveTypeFile } from "./imports.ts";
import { pagesFolder, routeTreePath } from "./inputs.ts";
import { oxc } from "./oxc.ts";
import { child, children, parsed, walk } from "./syntax.ts";
import type { Node } from "./syntax.ts";
import { isAppDeclaration } from "./type-check.ts";

/**
 * The most a part reads of the App's files, in characters, its pages'
 * imports, the globals and the route tree included: an App whose whole
 * check reads no more is one part. Measured in December 2026 in local
 * workerd with tsrs-wasm/'s module, whose ceiling is 94.4 MB
 * (`checkMemoryCeiling`), on synthetic Apps of 2,000 files and 3 M
 * characters, with the generated data model and functions at the
 * platform's maximum: at this bound the largest part took 72.9 MB of
 * WebAssembly memory, 76.0 MB with a type-heavy data model (whose
 * generated declarations alone are 550,000 characters that every page
 * reads); at 1.4 M, 77.7 and 81.3 MB. An App at today's limits (200
 * files, 1,000,000 characters of its own, 1,040,000 with what the host
 * generates) stays one check (52.6 MB, 0.3 s): at 1,000,000 it was two,
 * the larger 52.4 MB, in twice the time, as each part reads the kit's
 * types again.
 */
export const partCharacters = 1_200_000;

/** One check of an App's pages: its files, those read for their types alone, and the files it is the part for. */
export interface CheckPart {
  readonly files: Readonly<Record<string, string>>;
  readonly unreported: readonly string[];
  /** The pages (or other files) it is the check of; absent for the App's whole check. */
  readonly part?: readonly string[];
}

/** What a file names that TypeScript reads, and whether it is a global (`scanned`). */
interface Scan {
  /** Whether what it declares can reach every file: a script, or a file that declares a module or a global. */
  readonly global: boolean;
  /** The modules it names, as written: imports, `import()`, `import("…")` types, triple-slash paths, augmented modules. */
  readonly specifiers: readonly string[];
}

/** A triple-slash directive naming a file. */
const referencePath =
  /^[ \t]*\/\/\/[ \t]*<reference[ \t]+path[ \t]*=[ \t]*["'](?<path>[^"']+)["']/gmu;

/** Where a file may hold an `import()` or an `import("…")` type. */
const importCall = /\bimport\s*\(/u;

/** The statements that make a file a module, as TypeScript reads one. */
const moduleStatements = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "ExportAllDeclaration",
  "TSExportAssignment",
  "TSNamespaceExportDeclaration",
]);

/** A string literal's value, if `node` is one. */
const literalText = (node: Node | undefined): string | undefined =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : undefined;

/** Whether `statement` declares a module by name or the globals (`declare module "…"`, `declare global`). */
const isAmbient = (statement: Node): boolean => {
  const id = child(statement, "id");
  return (
    statement.type === "TSModuleDeclaration" &&
    (id?.type === "Literal" || statement.kind === "global")
  );
};

/**
 * What `source` names that TypeScript reads, and whether it is a global.
 * Read from its syntax; a file that doesn't parse is a global, with the
 * modules oxc found before the break (its compile says why, and its own
 * diagnostics are dropped, diagnostic.ts `together`).
 */
const scanned = (path: string, source: string): Scan => {
  const references = [...source.matchAll(referencePath)].flatMap(
    ({ groups }) => {
      const named = groups?.path;
      if (named === undefined) {
        return [];
      }
      return [isRelative(named) ? named : `./${named}`];
    }
  );
  const tree = parsed(path, source);
  if (tree === undefined) {
    const { sites } = oxc().transform(path, source, {
      react: false,
      optOuts: false,
      refresh: null,
      minify: true,
      sourceMap: false,
    });
    return {
      global: true,
      specifiers: [
        ...references,
        ...sites.flatMap(({ specifier }) => specifier ?? []),
      ],
    };
  }
  const specifiers = [...references];
  let module = false;
  let ambient = false;
  for (const statement of children(tree.program, "body")) {
    module ||= moduleStatements.has(statement.type);
    const named = literalText(child(statement, "source"));
    if (named !== undefined) {
      specifiers.push(named);
    }
    const reference = child(statement, "moduleReference");
    if (
      statement.type === "TSImportEqualsDeclaration" &&
      reference?.type === "TSExternalModuleReference"
    ) {
      module = true;
      const required = literalText(child(reference, "expression"));
      if (required !== undefined) {
        specifiers.push(required);
      }
    }
    if (isAmbient(statement)) {
      ambient = true;
      const augmented = literalText(child(statement, "id"));
      if (augmented !== undefined) {
        specifiers.push(augmented);
      }
    }
  }
  if (importCall.test(source)) {
    walk(tree.program, (node) => {
      if (node.type === "ImportExpression" || node.type === "TSImportType") {
        const named = literalText(child(node, "source"));
        if (named !== undefined) {
          specifiers.push(named);
        }
      }
    });
  }
  return { global: ambient || !module, specifiers };
};

/** The route options that are components: what a route's type never reads. */
const componentOptions = new Set([
  "component",
  "pendingComponent",
  "errorComponent",
  "notFoundComponent",
]);

/** The names a binding pattern declares. */
const bindingNames = (pattern: Node | undefined): string[] => {
  if (pattern === undefined) {
    return [];
  }
  switch (pattern.type) {
    case "Identifier": {
      return typeof pattern.name === "string" ? [pattern.name] : [];
    }
    case "ObjectPattern": {
      return children(pattern, "properties").flatMap((property) =>
        bindingNames(
          child(
            property,
            property.type === "RestElement" ? "argument" : "value"
          )
        )
      );
    }
    case "ArrayPattern": {
      return children(pattern, "elements").flatMap((element) =>
        bindingNames(element)
      );
    }
    case "RestElement": {
      return bindingNames(child(pattern, "argument"));
    }
    case "AssignmentPattern": {
      return bindingNames(child(pattern, "left"));
    }
    default: {
      return [];
    }
  }
};

/** The names a top-level statement declares, exported or not. */
const declaredNames = (statement: Node): string[] => {
  const inner =
    statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration"
      ? child(statement, "declaration")
      : statement;
  if (inner === undefined) {
    return [];
  }
  if (inner.type === "ImportDeclaration") {
    return children(inner, "specifiers").flatMap((specifier) =>
      bindingNames(child(specifier, "local"))
    );
  }
  if (inner.type === "VariableDeclaration") {
    return children(inner, "declarations").flatMap((declarator) =>
      bindingNames(child(declarator, "id"))
    );
  }
  return isAmbient(inner) ? [] : bindingNames(child(inner, "id"));
};

/** The `Route` a page exports: its statement, and the options object its last call is given, if written so. */
const routeOf = (
  body: readonly Node[]
): { statement: Node; options: Node | undefined } | undefined => {
  for (const statement of body) {
    const declaration = child(statement, "declaration");
    const declarator = children(declaration, "declarations").find(
      (each) => child(each, "id")?.name === "Route"
    );
    if (
      statement.type !== "ExportNamedDeclaration" ||
      declaration?.type !== "VariableDeclaration" ||
      declarator === undefined
    ) {
      continue;
    }
    // `createFileRoute("/x")({ … })`, `createRootRoute({ … })`.
    const init = child(declarator, "init");
    const [only, ...more] = children(init, "arguments");
    return {
      statement,
      options:
        init?.type === "CallExpression" &&
        more.length === 0 &&
        only?.type === "ObjectExpression"
          ? only
          : undefined,
    };
  }
  return undefined;
};

/** A property's key, when it is a name or a string, not computed. */
const keyOf = (property: Node): string | undefined => {
  const key = child(property, "key");
  if (property.type !== "Property" || property.computed === true) {
    return undefined;
  }
  return key?.type === "Identifier" && typeof key.name === "string"
    ? key.name
    : literalText(key);
};

/**
 * A page's route as another part reads it: its `Route` statement without
 * its components (`componentOptions`), and the statements of the page
 * that declare what that reads, transitively, in their order, as written.
 * Its `Route` is the same type as the page's: a route's type is its
 * path's and its options' but its components (TanStack Router's
 * `createFileRoute`), and every name the options read is declared as the
 * page declares it. Its other exports are left out: a file that imports
 * the page reads the page itself (`closureOf`). Undefined when the page
 * doesn't parse or exports no `Route`: then it is read as it is.
 */
export const routeStub = (path: string, source: string): string | undefined => {
  const tree = parsed(path, source);
  const body = children(tree?.program, "body");
  const route = routeOf(body);
  if (route === undefined) {
    return undefined;
  }
  const { statement, options } = route;
  const dropped = children(options, "properties").filter((property) =>
    componentOptions.has(keyOf(property) ?? "")
  );
  const referenced = new Set<string>();
  const read = (node: Node, skipped: readonly Node[] = []): void => {
    walk(node, (each) => {
      if (
        (each.type === "Identifier" || each.type === "JSXIdentifier") &&
        typeof each.name === "string" &&
        !skipped.some(
          ({ start, end }) => each.start >= start && each.end <= end
        )
      ) {
        referenced.add(each.name);
      }
    });
  };
  read(statement, dropped);
  // What declares a module or the globals stays, whatever reads it.
  const kept = new Set<Node>([
    statement,
    ...body.filter((each) => isAmbient(each)),
  ]);
  for (const each of kept) {
    if (each !== statement) {
      read(each);
    }
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const each of body) {
      if (
        !kept.has(each) &&
        declaredNames(each).some((name) => referenced.has(name))
      ) {
        kept.add(each);
        read(each);
        grew = true;
      }
    }
  }
  const routeText =
    options === undefined || dropped.length === 0
      ? source.slice(statement.start, statement.end)
      : `${source.slice(statement.start, options.start)}{ ${children(
          options,
          "properties"
        )
          .filter((property) => !dropped.includes(property))
          .map(({ start, end }) => source.slice(start, end))
          .join(", ")} }${source.slice(options.end, statement.end)}`;
  return `${body
    .filter((each) => kept.has(each))
    .map((each) =>
      each === statement ? routeText : source.slice(each.start, each.end)
    )
    .join("\n")}\n`;
};

/** An App's files as the parts read them: what each names, resolved, and each page's route stub. */
interface Graph {
  readonly sizes: ReadonlyMap<string, number>;
  /** Each file's App files it names, resolved as TypeScript resolves them. */
  readonly names: ReadonlyMap<string, readonly string[]>;
  readonly globals: ReadonlySet<string>;
  /** The pages the route tree imports, each with its stub and what that names, where it has one. */
  readonly stubs: ReadonlyMap<
    string,
    { readonly text: string; readonly names: readonly string[] }
  >;
}

/**
 * The App file `specifier` names from `importer`, as TypeScript resolves
 * it in a pages check: relative among the App's files, or by a name its
 * options map (`paths`) to one of them.
 */
const resolvedFile = (
  importer: string,
  specifier: string,
  files: ReadonlySet<string>,
  paths: Readonly<Record<string, string>>
): string | undefined => {
  if (isRelative(specifier)) {
    return resolveTypeFile(importer, specifier, files);
  }
  const mapped = paths[specifier];
  return mapped !== undefined && files.has(mapped) ? mapped : undefined;
};

/** The App files a check's options map names to (`paths`), each as its single target, relative to the App. */
const mappedFiles = (paths: unknown): Record<string, string> =>
  typeof paths === "object" && paths !== null
    ? Object.fromEntries(
        Object.entries(paths).flatMap(([name, targets]) => {
          const target: unknown = Array.isArray(targets)
            ? targets.at(0)
            : undefined;
          return typeof target === "string"
            ? [[name, target.replace(/^\.\//u, "")]]
            : [];
        })
      )
    : {};

const graphOf = (
  app: Readonly<Record<string, string>>,
  paths: Readonly<Record<string, string>>
): Graph => {
  const files = new Set(Object.keys(app));
  const resolved = (
    importer: string,
    specifiers: readonly string[]
  ): string[] => [
    ...new Set(
      specifiers.flatMap(
        (specifier) => resolvedFile(importer, specifier, files, paths) ?? []
      )
    ),
  ];
  const sizes = new Map<string, number>();
  const names = new Map<string, readonly string[]>();
  const globals = new Set<string>();
  for (const [path, source] of Object.entries(app)) {
    const { global, specifiers } = scanned(path, source);
    sizes.set(path, source.length);
    names.set(path, resolved(path, specifiers));
    if (global) {
      globals.add(path);
    }
  }
  const stubs = new Map<string, { text: string; names: readonly string[] }>();
  for (const page of names.get(routeTreePath) ?? []) {
    const text = page.startsWith(pagesFolder)
      ? routeStub(page, app[page] ?? "")
      : undefined;
    if (text !== undefined) {
      stubs.set(page, {
        text,
        names: resolved(page, scanned(page, text).specifiers),
      });
    }
  }
  return { sizes, names, globals, stubs };
};

/** What one part reads: its files as they are, its other parts' pages as their stubs, and the characters in all. */
interface Closure {
  readonly real: ReadonlySet<string>;
  readonly stubbed: ReadonlySet<string>;
  readonly size: number;
}

/**
 * What a check of `roots` reads, as TypeScript would: every file they
 * name, transitively. A page the route tree alone names is its stub
 * (`routeStub`); one any other file names is the page itself, as that
 * file reads more of it than its `Route`.
 */
const closureOf = (graph: Graph, roots: Iterable<string>): Closure => {
  const real = new Set<string>();
  const stubbed = new Set<string>();
  const pending: [string, boolean][] = [...roots].map((root) => [root, false]);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [file, fromTree] = next;
    const stub = graph.stubs.get(file);
    if (real.has(file) || (fromTree && stubbed.has(file))) {
      continue;
    }
    if (fromTree && stub !== undefined) {
      stubbed.add(file);
      pending.push(
        ...stub.names.map((name): [string, boolean] => [name, false])
      );
      continue;
    }
    stubbed.delete(file);
    real.add(file);
    const fromHere = file === routeTreePath;
    pending.push(
      ...(graph.names.get(file) ?? []).map((name): [string, boolean] => [
        name,
        fromHere,
      ])
    );
  }
  let size = 0;
  for (const file of real) {
    size += graph.sizes.get(file) ?? 0;
  }
  for (const file of stubbed) {
    size += graph.stubs.get(file)?.text.length ?? 0;
  }
  return { real, stubbed, size };
};

/**
 * Where a file is in the tree its parts are drawn from: its folders,
 * and a page's name split at its dots too, as TanStack's flat routes name
 * a route's path (`a.b.tsx` is `a/b.tsx`).
 */
const placeOf = (file: string): string[] => {
  const folders = file.split("/");
  const name = folders.pop() ?? "";
  if (!file.startsWith(pagesFolder)) {
    return [...folders, name];
  }
  const extension = /\.tsx?$/u.exec(name)?.[0] ?? "";
  const segments = name.slice(0, name.length - extension.length).split(".");
  const last = segments.pop() ?? "";
  return [...folders, ...segments, `${last}${extension}`];
};

/** A file with its place (`placeOf`). */
type Placed = readonly [file: string, place: readonly string[]];

const filesOf = (members: readonly Placed[]): string[] =>
  members.map(([file]) => file);

/**
 * `files` in groups that each read at most `bound` (`size`) where a
 * group can: by their places (`placeOf`), a folder whole when it fits,
 * else its entries, in order, as many together as fit, each entry that
 * doesn't fit alone split the same way, down to a file alone. The same
 * files give the same groups, and an edit moves a file to another group
 * only when it changes what fits.
 */
const grouped = (
  files: readonly string[],
  size: (group: readonly string[]) => number,
  bound: number
): string[][] => {
  const within = (depth: number, members: readonly Placed[]): string[][] => {
    if (members.length === 1 || size(filesOf(members)) <= bound) {
      return [filesOf(members)];
    }
    const entries = new Map<string, Placed[]>();
    for (const member of members) {
      const [, place] = member;
      // A file that ends here is an entry of its own, never a folder's.
      const name =
        place.length === depth + 1 ? `${place[depth]}\0` : (place[depth] ?? "");
      entries.set(name, [...(entries.get(name) ?? []), member]);
    }
    const groups: string[][] = [];
    let current: Placed[] = [];
    for (const name of [...entries.keys()].toSorted()) {
      const entry = entries.get(name) ?? [];
      const joined = [...current, ...entry];
      if (size(filesOf(joined)) <= bound) {
        current = joined;
        continue;
      }
      if (current.length > 0) {
        groups.push(filesOf(current));
      }
      current = [];
      if (size(filesOf(entry)) <= bound) {
        current = entry;
      } else {
        groups.push(...within(depth + 1, entry));
      }
    }
    if (current.length > 0) {
      groups.push(filesOf(current));
    }
    return groups;
  };
  return files.length === 0
    ? []
    : within(
        0,
        files.map((file): Placed => [file, placeOf(file)])
      );
};

/**
 * The checks of an App's pages (`app`, every file a pages check reads,
 * the route tree among them; `unreported`, those read for their types
 * alone; `paths`, the names its options map to App files): its whole
 * check when that reads at most `bound` characters, else its parts
 * (see above), each reading at most `bound` where its pages allow. The
 * App's own declaration files are checked in a part of their own, the
 * one check that checks declaration files (type-check.ts
 * `isAppDeclaration`), with what they import and the globals.
 */
export const checkParts = (
  app: Readonly<Record<string, string>>,
  { paths, unreported }: { paths: unknown; unreported: readonly string[] },
  bound: number
): CheckPart[] => {
  const typesOnly = new Set(unreported);
  const roots = Object.keys(app)
    .filter((path) => !typesOnly.has(path))
    .toSorted();
  const declarations = roots.filter((path) => isAppDeclaration(path));
  const checked = roots.filter((path) => !isAppDeclaration(path));
  const whole: CheckPart = {
    files: app,
    unreported,
    ...(declarations.length === 0 ? {} : { part: checked }),
  };
  if (
    declarations.length === 0 &&
    roots.reduce((sum, path) => sum + (app[path]?.length ?? 0), 0) <= bound
  ) {
    return [whole];
  }
  const graph = graphOf(app, mappedFiles(paths));
  // The server code read for its types is never a root, a script or not.
  const globals = [...graph.globals]
    .filter((path) => !typesOnly.has(path))
    .toSorted();
  const closure = (files: readonly string[]): Closure =>
    closureOf(graph, [...files, ...globals]);
  const partOf = (files: readonly string[]): CheckPart => {
    const { real, stubbed } = closure(files);
    const read = [...real, ...stubbed].toSorted();
    return {
      files: Object.fromEntries(
        read.map((path) => [
          path,
          stubbed.has(path)
            ? (graph.stubs.get(path)?.text ?? "")
            : (app[path] ?? ""),
        ])
      ),
      unreported: read.filter(
        (path) => typesOnly.has(path) || stubbed.has(path)
      ),
      part: files,
    };
  };
  const ofDeclarations =
    declarations.length === 0 ? [] : [partOf(declarations)];
  if (closureOf(graph, roots).size <= bound) {
    return [whole, ...ofDeclarations];
  }
  const size = (files: readonly string[]): number => closure(files).size;
  const pageParts = grouped([...graph.stubs.keys()].toSorted(), size, bound);
  const reached = new Set(
    pageParts.flatMap((files) => [...closure(files).real])
  );
  const rest = checked.filter(
    (path) => !reached.has(path) && !globals.includes(path)
  );
  return [
    ...[...pageParts, ...grouped(rest, size, bound)].map((files) =>
      partOf(files.toSorted())
    ),
    ...ofDeclarations,
  ];
};
