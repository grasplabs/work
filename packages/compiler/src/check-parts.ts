/**
 * Every App's pages check, in parts: a part is a group of pages, what they
 * import (types too, as TypeScript resolves them) and the App's globals,
 * so what one check reads follows its part, not the App's size. An App
 * whose check reads at most `partCharacters` is one part.
 *
 * The route tree, a global, imports every page for its `Route`, which
 * types every link, `useSearch` and loader: in a part, another part's page
 * is its route alone (`routeStub`), the same type from the same code, its
 * diagnostics left to its own part. Files no page reaches are checked by
 * folder, and the App's declaration files in a part of their own, the one
 * check that checks declaration files (type-check.ts `isAppDeclaration`).
 * Every file is checked where it reads what the whole App's check would,
 * so the parts find what that check finds (checked-build.ts
 * `withTypeCheck` keeps each finding once).
 */
import { isRelative } from "./app-code.ts";
import { resolveTypeFile } from "./imports.ts";
import { pagesFolder, routeTreePath } from "./inputs.ts";
import { child, children, parsed, walk } from "./syntax.ts";
import type { Node, Parsed } from "./syntax.ts";
import { isAppDeclaration } from "./type-check.ts";

/**
 * The most a part reads of the App's files, in characters. Measured in
 * December 2026 in local workerd (ceiling 94.4 MB, `checkMemoryCeiling`)
 * on Apps of 2,000 files and 3 M characters: the largest part took
 * 72.9 MB, 76.0 MB with a type-heavy data model; at 1.4 M, 77.7 and
 * 81.3 MB. An App at today's limits (1.04 M with what the host generates)
 * stays one part: at 1 M it split in two, for no less memory, in twice
 * the time, as each part reads the kit's types again.
 */
export const partCharacters = 1_200_000;

/** The host's file in every part that imports every kit module the App imports (`checkParts`). */
const kitImportsPath = ".grasp/kit-imports.ts";

/** One check of an App's pages: its files, those read for their types alone, and the files it is the check of. */
export interface CheckPart {
  readonly files: Readonly<Record<string, string>>;
  readonly unreported: readonly string[];
  readonly part: readonly string[];
}

/** What a file names that TypeScript reads, and whether it is a global (`scanned`). */
interface Scan {
  /** Whether what it declares can reach every file: a script, or a file that declares a module or a global. */
  readonly global: boolean;
  /** The modules it names, as written: imports, `import()`, `import("…")` types, triple-slash paths, augmented modules. */
  readonly specifiers: readonly string[];
}

/**
 * A triple-slash directive, as TypeScript reads one from the text of a
 * line comment before a file's first statement: the file it names
 * (`path`), or what it adds to every file's types (a lib, a package's
 * types, no default lib).
 */
const tripleSlash =
  /^\/\s*<reference\s+(?<kind>path|lib|types|no-default-lib)\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')/u;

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

/** What an `import()` names: a string, or a template without substitutions, as TypeScript resolves both. */
const importedName = (node: Node | undefined): string | undefined => {
  const [quasi, ...more] = children(node, "quasis");
  const cooked = child(quasi, "value")?.cooked;
  return node?.type === "TemplateLiteral" &&
    more.length === 0 &&
    typeof cooked === "string"
    ? cooked
    : literalText(node);
};

/**
 * What a file's triple-slash directives name (`tripleSlash`), as
 * TypeScript reads them from its line comments before its first statement
 * (`first`): the files, and whether one adds to every file's types.
 */
const directivesOf = (
  comments: Parsed["comments"],
  first: number
): { paths: string[]; global: boolean } => {
  const paths: string[] = [];
  let global = false;
  for (const { type, value, end } of comments) {
    const directive =
      type === "Line" && end <= first
        ? tripleSlash.exec(value)?.groups
        : undefined;
    if (directive?.kind === "path") {
      const named = directive.double ?? directive.single ?? "";
      paths.push(isRelative(named) ? named : `./${named}`);
    } else if (directive !== undefined) {
      global = true;
    }
  }
  return { paths, global };
};

/**
 * What `source` names that TypeScript reads, and whether it is a global,
 * from its parsed tree and comments alone. A file that doesn't parse is a
 * global naming nothing: its compile fails the build, and diagnostic.ts
 * `mergeDiagnostics` drops its own diagnostics.
 */
const scanned = (path: string, source: string): Scan => {
  const tree = parsed(path, source);
  if (tree === undefined) {
    return { global: true, specifiers: [] };
  }
  const body = children(tree.program, "body");
  const directives = directivesOf(
    tree.comments,
    body[0]?.start ?? source.length
  );
  const specifiers = directives.paths;
  let module = false;
  let ambient = directives.global;
  for (const statement of body) {
    module ||= moduleStatements.has(statement.type);
    // `export as namespace X`: the module is the global `X` too.
    ambient ||= statement.type === "TSNamespaceExportDeclaration";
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
  walk(tree.program, (node) => {
    if (node.type === "ImportExpression" || node.type === "TSImportType") {
      const named = importedName(child(node, "source"));
      if (named !== undefined) {
        specifiers.push(named);
      }
    }
  });
  return { global: ambient || !module, specifiers };
};

/** The route options that are components: what a route's type never reads. */
const componentOptions = new Set([
  "component",
  "pendingComponent",
  "errorComponent",
  "notFoundComponent",
]);

/** Every name of `names`, or undefined when one of them isn't known. */
const allNames = (names: (string[] | undefined)[]): string[] | undefined =>
  names.some((each) => each === undefined)
    ? undefined
    : names.flatMap((each) => each ?? []);

/** The names a binding pattern declares; undefined for a pattern not known here. */
const bindingNames = (pattern: Node | undefined): string[] | undefined => {
  if (pattern === undefined) {
    return undefined;
  }
  switch (pattern.type) {
    case "Identifier": {
      return typeof pattern.name === "string" ? [pattern.name] : undefined;
    }
    case "ObjectPattern": {
      return allNames(
        children(pattern, "properties").map((property) =>
          bindingNames(
            child(
              property,
              property.type === "RestElement" ? "argument" : "value"
            )
          )
        )
      );
    }
    case "ArrayPattern": {
      return allNames(
        children(pattern, "elements").map((element) => bindingNames(element))
      );
    }
    case "RestElement": {
      return bindingNames(child(pattern, "argument"));
    }
    case "AssignmentPattern": {
      return bindingNames(child(pattern, "left"));
    }
    default: {
      return undefined;
    }
  }
};

/** A namespace's own name: `A` of `namespace A.B`. */
const namespaceName = (id: Node | undefined): string[] | undefined => {
  let named = id;
  while (named?.type === "TSQualifiedName") {
    named = child(named, "left");
  }
  return bindingNames(named);
};

/** The declarations that declare a name by their `id`. */
const namedByTheirId = new Set([
  "FunctionDeclaration",
  "TSDeclareFunction",
  "ClassDeclaration",
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
  "TSEnumDeclaration",
  "TSImportEqualsDeclaration",
]);

/**
 * The names a top-level statement of a page declares, when a route stub
 * may leave it out should none of them be read (`routeStub`): an import's,
 * a declaration's (a namespace's by its first name), none for an export
 * of what is declared elsewhere, which the route tree never reads.
 * Undefined for any other statement, which a stub always keeps: an import
 * for its effect, `declare module` or `declare global`, an `if` or a block
 * whose `var` declares a name for the whole file, anything not known here.
 */
const droppableNames = (statement: Node): string[] | undefined => {
  const { type } = statement;
  if (type === "ImportDeclaration") {
    const specifiers = children(statement, "specifiers");
    return specifiers.length === 0
      ? undefined
      : allNames(
          specifiers.map((specifier) => bindingNames(child(specifier, "local")))
        );
  }
  const declaration = child(statement, "declaration");
  if (
    type === "ExportNamedDeclaration" ||
    type === "ExportDefaultDeclaration"
  ) {
    if (declaration === undefined) {
      return [];
    }
    if (
      type === "ExportDefaultDeclaration" &&
      !namedByTheirId.has(declaration.type)
    ) {
      // `export default` of an expression: it declares nothing.
      return child(declaration, "id") === undefined ? [] : undefined;
    }
    return droppableNames(declaration);
  }
  if (type === "ExportAllDeclaration") {
    return [];
  }
  if (type === "VariableDeclaration") {
    return allNames(
      children(statement, "declarations").map((declarator) =>
        bindingNames(child(declarator, "id"))
      )
    );
  }
  if (type === "TSModuleDeclaration") {
    return isAmbient(statement)
      ? undefined
      : namespaceName(child(statement, "id"));
  }
  return namedByTheirId.has(type)
    ? bindingNames(child(statement, "id"))
    : undefined;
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
 * A page's route as another part reads it: the page as written, but its
 * `Route` without its components (`componentOptions`), and without each
 * import and declaration whose names nothing it keeps reads
 * (`droppableNames`); every other statement stays. Its `Route` is the same
 * type as the page's: a route's type is its path's and its options' but
 * its components (TanStack Router's `createFileRoute`), and every name the
 * options read is declared as the page declares it. Its other exports are
 * left out: a file that imports the page reads the page itself
 * (`closureOf`). Undefined when the page doesn't parse or exports no
 * `Route`: then it is read as it is.
 */
const routeStub = (path: string, source: string): string | undefined => {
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
  // What may not be left out stays, whatever reads it.
  const kept = new Set<Node>([
    statement,
    ...body.filter((each) => droppableNames(each) === undefined),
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
        (droppableNames(each) ?? []).some((name) => referenced.has(name))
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

/** An App's files as the parts read them: what each names, resolved. */
interface Graph {
  readonly sizes: ReadonlyMap<string, number>;
  /** Each file's modules of the kit it names by name. */
  readonly kit: ReadonlyMap<string, readonly string[]>;
  /** Each file's App files it names, resolved as TypeScript resolves them. */
  readonly names: ReadonlyMap<string, readonly string[]>;
  readonly globals: ReadonlySet<string>;
}

/** The pages the route tree imports, each with its stub and what that names, where it has one. */
type Stubs = ReadonlyMap<
  string,
  { readonly text: string; readonly names: readonly string[] }
>;

/** No page read as its stub: every page whole, as one part reads them. */
const noStubs: Stubs = new Map();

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

/** The App files `specifiers` name from `importer` (`resolvedFile`), each once. */
const resolvedFiles = (
  importer: string,
  specifiers: readonly string[],
  files: ReadonlySet<string>,
  paths: Readonly<Record<string, string>>
): string[] => [
  ...new Set(
    specifiers.flatMap(
      (specifier) => resolvedFile(importer, specifier, files, paths) ?? []
    )
  ),
];

const graphOf = (
  app: Readonly<Record<string, string>>,
  paths: Readonly<Record<string, string>>,
  allowed: ReadonlySet<string>
): Graph => {
  const files = new Set(Object.keys(app));
  const sizes = new Map<string, number>();
  const kit = new Map<string, readonly string[]>();
  const names = new Map<string, readonly string[]>();
  const globals = new Set<string>();
  for (const [path, source] of Object.entries(app)) {
    const { global, specifiers } = scanned(path, source);
    sizes.set(path, source.length);
    kit.set(
      path,
      specifiers.filter((specifier) => allowed.has(specifier))
    );
    names.set(path, resolvedFiles(path, specifiers, files, paths));
    if (global) {
      globals.add(path);
    }
  }
  return { sizes, kit, names, globals };
};

/** The stubs (`routeStub`) of the pages the route tree names in `graph`. */
const routeStubs = (
  app: Readonly<Record<string, string>>,
  paths: Readonly<Record<string, string>>,
  graph: Graph
): Stubs => {
  const files = new Set(Object.keys(app));
  const stubs = new Map<string, { text: string; names: readonly string[] }>();
  for (const page of graph.names.get(routeTreePath) ?? []) {
    const text = page.startsWith(pagesFolder)
      ? routeStub(page, app[page] ?? "")
      : undefined;
    if (text !== undefined) {
      stubs.set(page, {
        text,
        names: resolvedFiles(
          page,
          scanned(page, text).specifiers,
          files,
          paths
        ),
      });
    }
  }
  return stubs;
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
const closureOf = (
  graph: Graph,
  stubs: Stubs,
  roots: Iterable<string>
): Closure => {
  const real = new Set<string>();
  const stubbed = new Set<string>();
  const pending: [string, boolean][] = [...roots].map((root) => [root, false]);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [file, fromTree] = next;
    const stub = stubs.get(file);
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
    size += stubs.get(file)?.text.length ?? 0;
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
 * The checks of an App's pages (`app`, the route tree among them;
 * `unreported`, the files read for their types alone; `paths` and
 * `allowed`, what its options resolve by name): one when all of it reads
 * at most `bound` characters, else its pages grouped (`grouped`), then the
 * files they don't reach; and its declaration files' own.
 */
export const checkParts = (
  app: Readonly<Record<string, string>>,
  {
    paths,
    unreported,
    allowed,
  }: {
    paths: unknown;
    unreported: readonly string[];
    allowed: ReadonlySet<string>;
  },
  bound: number
): CheckPart[] => {
  const typesOnly = new Set(unreported);
  const roots = Object.keys(app)
    .filter((path) => !typesOnly.has(path))
    .toSorted();
  const declarations = roots.filter((path) => isAppDeclaration(path));
  const checked = roots.filter((path) => !isAppDeclaration(path));
  const mapped = mappedFiles(paths);
  const graph = graphOf(app, mapped, allowed);
  // Every file a root: a page is read whole, never as its stub.
  const all = closureOf(graph, noStubs, roots);
  // In every part: a package's declarations can declare globals (redux's
  // `Symbol.observable`) that the App's whole check gives every file.
  const kit = [
    ...new Set([...all.real].flatMap((path) => graph.kit.get(path) ?? [])),
  ].toSorted();
  const kitImports = `${kit
    .map(
      (name, at) =>
        `import type * as kit${String(at)} from ${JSON.stringify(name)};`
    )
    .join("\n")}\nexport {};\n`;
  // The server code read for its types is never a root, a script or not.
  const globals = [...graph.globals]
    .filter((path) => !typesOnly.has(path))
    .toSorted();
  // Only a split or a separate declarations part reads another part's
  // pages as their stubs: a plain single-part check never makes them.
  const split = all.size > bound;
  const stubs =
    split || declarations.length > 0 ? routeStubs(app, mapped, graph) : noStubs;
  const closure = (files: readonly string[]): Closure =>
    closureOf(graph, stubs, [...files, ...globals]);
  const size = (files: readonly string[]): number => closure(files).size;
  const pageParts = split
    ? grouped([...stubs.keys()].toSorted(), size, bound)
    : [checked];
  const reached = new Set(
    pageParts.flatMap((files) => [...closure(files).real])
  );
  const rest = checked.filter(
    (path) => !reached.has(path) && !globals.includes(path)
  );
  const checkOf = (files: readonly string[], kitRead: string): CheckPart => {
    const { real, stubbed } = closure(files);
    const read = [...real, ...stubbed].toSorted();
    return {
      files: {
        ...Object.fromEntries(
          read.map((path) => [
            path,
            stubbed.has(path)
              ? (stubs.get(path)?.text ?? "")
              : (app[path] ?? ""),
          ])
        ),
        [kitImportsPath]: kitRead,
      },
      unreported: read.filter(
        (path) => typesOnly.has(path) || stubbed.has(path)
      ),
      part: files.toSorted(),
    };
  };
  return [
    ...[...pageParts, ...grouped(rest, size, bound)].map((files) =>
      checkOf(files, kitImports)
    ),
    // Only the kit its files import: it checks every declaration file it
    // reads, and every kit module the App imports took it from 57 to 88 MB.
    ...(declarations.length === 0
      ? []
      : [checkOf(declarations, "export {};\n")]),
  ];
};
