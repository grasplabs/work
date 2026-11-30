import { wholeEntry } from "@grasp-os/shared/packages";
import type { PackageImports } from "@grasp-os/shared/packages";

import { parseProgram } from "../common/oxc-parse.ts";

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

/** The text of a module export name: an identifier's, or a string's. */
const nameOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return undefined;
  }
  const name = node.type === "Literal" ? node.value : node.name;
  return typeof name === "string" ? name : undefined;
};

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
 * and names, or nothing for a statement that names none, or only types.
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
          : (nameOf(each.imported) ?? wholeEntry);
      }),
    };
  }
  if (statement.type === "ExportNamedDeclaration") {
    const values = nodesOf(statement.specifiers).filter(
      (each) => !isType(each, "exportKind")
    );
    return isType(statement, "exportKind") || values.length === 0
      ? undefined
      : {
          specifier,
          names: values.map((each) => nameOf(each.local) ?? wholeEntry),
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
 * What the TypeScript files `sources` (path and source) take of each of
 * `entries`, the approved entries (`PackageImports`). A file that names
 * no entry isn't parsed; one that doesn't parse takes every entry it
 * names whole, as nothing says what it takes of them (its build says why
 * it doesn't compile).
 */
export const packageImportsOf = (
  sources: Iterable<readonly [path: string, source: string]>,
  entries: readonly string[]
): PackageImports => {
  const approved = new Set(entries);
  const taken = new Map<string, Set<string>>();
  const take = (specifier: string, names: readonly string[]): void => {
    if (approved.has(specifier)) {
      const set = taken.get(specifier) ?? new Set();
      for (const name of names) {
        set.add(name);
      }
      taken.set(specifier, set);
    }
  };
  for (const [path, source] of sources) {
    const named = entries.filter((entry) => source.includes(entry));
    if (named.length === 0) {
      continue;
    }
    let program: unknown;
    try {
      ({ program } = parseProgram(
        source,
        path.endsWith(".tsx") ? "tsx" : "ts"
      ));
    } catch (error) {
      // What doesn't parse, or runs the parser out of its memory.
      if (
        !(
          error instanceof SyntaxError ||
          error instanceof WebAssembly.RuntimeError
        )
      ) {
        throw error;
      }
      for (const entry of named) {
        take(entry, [wholeEntry]);
      }
      continue;
    }
    if (!isNode(program)) {
      continue;
    }
    for (const statement of nodesOf(program.body)) {
      const takes = statementTakes(statement);
      if (takes !== undefined) {
        take(takes.specifier, takes.names);
      }
    }
    const dynamic: string[] = [];
    dynamicImports(program, dynamic);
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
