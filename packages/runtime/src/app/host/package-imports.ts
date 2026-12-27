import {
  entryLoads,
  entryPackage,
  moduleExportNameOf,
  packageEntrySchema,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { PackageImports } from "@grasp-os/shared/packages";

import { parseProgram } from "../../common/oxc-parse.ts";
import type { Comment } from "../../common/oxc-parse.ts";

// What an App's code takes of its approved npm packages, read from its
// syntax in the host's own isolate (oxc-parse.ts) before the package
// builder builds them, as Vite's dependency scan reads an app's imports
// before it bundles its dependencies: each entry is then built down to
// what is taken of it (`PackageImports`). Syntax alone, so it can take
// more than the compiled code does (a name used only as a type, which
// compiling drops), never less: the compiler holds the compiled code's
// imports to what each built module exports, and refuses one it doesn't.

/** A syntax node, as far as this reads one. */
type Node = Readonly<Record<string, unknown>> & { readonly type: string };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

const nodesOf = (value: unknown): Node[] =>
  Array.isArray(value) ? value.filter(isNode) : [];

/** The specifier `node` (a string literal, or a template without substitutions) holds. */
const specifierOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return undefined;
  }
  if (node.type === "Literal") {
    return typeof node.value === "string" ? node.value : undefined;
  }
  const quasis = node.type === "TemplateLiteral" ? nodesOf(node.quasis) : [];
  const [only] = quasis;
  const value: unknown = quasis.length === 1 ? only?.value : undefined;
  const cooked: unknown =
    typeof value === "object" && value !== null
      ? Reflect.get(value, "cooked")
      : undefined;
  return typeof cooked === "string" ? cooked : undefined;
};

const isType = (node: Node, key: "importKind" | "exportKind"): boolean =>
  node[key] === "type";

/**
 * What a top-level statement takes of the module it names: its specifier
 * and names (none for one that imports it for what it does as it loads),
 * or nothing for a statement that names none, or only types.
 */
const statementTakes = (
  statement: Node
): { specifier: string; names: string[] } | undefined => {
  const specifier = specifierOf(statement.source);
  if (specifier === undefined) {
    return undefined;
  }
  if (statement.type === "ImportDeclaration") {
    const specifiers = nodesOf(statement.specifiers);
    const values = specifiers.filter((each) => !isType(each, "importKind"));
    // `import type`, or `import { type A }` alone: erased whole.
    if (
      isType(statement, "importKind") ||
      (specifiers.length > 0 && values.length === 0)
    ) {
      return undefined;
    }
    return {
      specifier,
      names: values.map((each) => {
        if (each.type === "ImportDefaultSpecifier") {
          return "default";
        }
        return each.type === "ImportNamespaceSpecifier"
          ? wholeEntry
          : (moduleExportNameOf(each.imported) ?? wholeEntry);
      }),
    };
  }
  if (statement.type === "ExportNamedDeclaration") {
    const specifiers = nodesOf(statement.specifiers);
    const values = specifiers.filter((each) => !isType(each, "exportKind"));
    // `export type`, or `export { type A }` alone: erased whole. An
    // `export {} from` loads the module, as an `import {} from` does.
    return isType(statement, "exportKind") ||
      (specifiers.length > 0 && values.length === 0)
      ? undefined
      : {
          specifier,
          names: values.map(
            (each) => moduleExportNameOf(each.local) ?? wholeEntry
          ),
        };
  }
  // `export * from`, `export * as ns from`: every name.
  return statement.type === "ExportAllDeclaration" &&
    !isType(statement, "exportKind")
    ? { specifier, names: [wholeEntry] }
    : undefined;
};

/** Each `import()` under `node` that names a module in quotes, by its specifier. */
const dynamicImports = (node: Node, found: string[]): void => {
  const pending: unknown[] = [node];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (Array.isArray(next)) {
      const items: unknown[] = next;
      pending.push(...items);
    } else if (isNode(next)) {
      if (next.type === "ImportExpression") {
        const specifier = specifierOf(next.source);
        if (specifier !== undefined) {
          found.push(specifier);
        }
      }
      for (const value of Object.values(next)) {
        if (typeof value === "object" && value !== null) {
          pending.push(value);
        }
      }
    }
  }
};

/**
 * Each import source a `@jsxImportSource` pragma in `comments` names:
 * the JSX of the file is compiled to calls of its `jsx-runtime`, which
 * no statement of the source imports. Read in every comment, though the
 * transform reads only those before the first statement: more than it
 * takes, never less.
 */
const jsxImportSources = (comments: readonly Comment[]): string[] =>
  comments.flatMap(({ value }) =>
    [...value.matchAll(/@jsxImportSource\s+(?<source>\S+)/gu)].flatMap(
      (match) => match.groups?.source ?? []
    )
  );

/** The module the automatic JSX runtime of `source` imports its calls from. */
const jsxRuntimeOf = (source: string): string => `${source}/jsx-runtime`;

/**
 * Whether `source` may import an entry of one of `packages`: it holds a
 * package's name, an escape that may spell one in a specifier
 * (`"\x64ate-fns"`), or a `@jsxImportSource` pragma. Any other file isn't
 * parsed.
 */
const mayImport = (source: string, packages: readonly string[]): boolean =>
  source.includes("\\") ||
  source.includes("@jsxImportSource") ||
  packages.some((name) => source.includes(name));

/** Each quoted text of `source`: what a file the parser doesn't read may import. */
const quotedTexts = (source: string): string[] =>
  [...source.matchAll(/["'`](?<text>[^"'`\s]+)["'`]/gu)].flatMap(
    (match) => match.groups?.text ?? []
  );

/**
 * What the TypeScript files `sources` (path and source) take of each
 * entry of `packages`, the approved direct dependencies, whose approval
 * covers every entry of them, `date-fns` and `date-fns/format` alike
 * (`PackageImports`). A file that names no package isn't parsed; one the
 * parser doesn't read, for whatever reason, takes every entry it quotes
 * whole, as nothing says what it takes of them (its build says why, if it
 * doesn't compile).
 */
export const packageImportsOf = (
  sources: Iterable<readonly [path: string, source: string]>,
  packages: readonly string[]
): PackageImports => {
  const approved = new Set(packages);
  const taken = new Map<string, Set<string>>();
  const take = (specifier: string, names: readonly string[]): void => {
    if (
      approved.has(entryPackage(specifier)) &&
      packageEntrySchema.safeParse(specifier).success
    ) {
      const set = taken.get(specifier) ?? new Set();
      for (const name of names) {
        set.add(name);
      }
      taken.set(specifier, set);
    }
  };
  for (const [path, source] of sources) {
    if (!mayImport(source, packages)) {
      continue;
    }
    let parsed: ReturnType<typeof parseProgram>;
    try {
      parsed = parseProgram(source, path.endsWith(".tsx") ? "tsx" : "ts");
    } catch {
      // What doesn't parse, or runs the parser out of its memory or the
      // stack (a `RangeError` on input nested too deep), as
      // server-syntax.ts reads such a file: nothing says what it takes.
      for (const text of quotedTexts(source)) {
        take(text, [wholeEntry]);
      }
      continue;
    }
    const { program, comments } = parsed;
    for (const each of jsxImportSources(comments)) {
      take(jsxRuntimeOf(each), [wholeEntry]);
    }
    const tree: unknown = program;
    if (!isNode(tree)) {
      continue;
    }
    for (const statement of nodesOf(tree.body)) {
      const takes = statementTakes(statement);
      // One that takes no name loads the entry, as compiling keeps it
      // (`import {} from` as `import`): its side effects run, whatever
      // other statements take of it.
      if (takes !== undefined) {
        take(
          takes.specifier,
          takes.names.length === 0 ? [entryLoads] : takes.names
        );
      }
    }
    const dynamic: string[] = [];
    dynamicImports(tree, dynamic);
    for (const specifier of dynamic) {
      take(specifier, [wholeEntry]);
    }
  }
  return Object.fromEntries(
    [...taken]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([entry, names]) => [entry, [...names].toSorted()])
  );
};
