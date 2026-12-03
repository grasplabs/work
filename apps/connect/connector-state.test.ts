import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { analyze } from "eslint-scope";
import type { Reference, Scope, Variable } from "eslint-scope";
import { parseSync } from "oxc-parser";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { buildConnectors, connectorEntries } from "./build.ts";

// A native connector's isolate serves every person's calls of it in an
// organization (src/connector-isolate.ts), so what one call leaves in the
// isolate's memory, the next reads, whoever makes it. grasp/no-module-state
// holds our own source to keeping nothing there; this reads what connect
// actually ships, the release's built connectors, libraries and all, for
// state a call could change: a module-scope binding (or one of a function
// run once as the module loads) reassigned, or written into (a member, an
// index, a collection's `.set`/`.add`/`.push`…) from inside a function; a
// class's static field; a write to `globalThis`. Each kind found is listed
// below with why it holds nothing of a call's. Something new fails until
// someone reads it and adds it, or removes it.
//
// A kind is what the bundle's minifier can't rename: how the binding is
// made and the expressions that change it, every name of the bundle's own
// read as `_`. So the list is the same however the bundle names things,
// and a new state of a kind listed still fails once there are more of it
// than the list allows.

/** A kind of state found, with how many of it a connector may hold and why it is harmless. */
interface Allowed {
  most: number;
  why: string;
}

/** The state the release's connectors hold, each judged harmless. */
const allowed = new Map<string, Allowed>([
  [
    "new WeakMap :: _.set(_,{depth:_,descriptor:_,weight:_})",
    {
      most: 1,
      why: "runtime's measure of each sealed value descriptor, keyed by the descriptor the code defined (descriptor-seal.ts)",
    },
  ],
  [
    "new WeakMap :: _.set(_,_)",
    {
      most: 3,
      why: "runtime's field names and schemas of a descriptor (value-interpreter.ts, value-schema.ts) and zod's JSON Schema defs, each keyed by a schema object the code defined",
    },
  ],
  [
    "new WeakMap :: _.set(_,_===_)",
    {
      most: 1,
      why: "zod's cycle marks, keyed by a schema object",
    },
  ],
  [
    "undefined :: _=_._zod | _=void 0",
    {
      most: 1,
      why: "zod's lazy getter, defining a schema's own property: set and cleared within one synchronous call",
    },
  ],
  [
    "!1 :: _=!0 | _=!1 | _||=_",
    {
      most: 1,
      why: "zod's flag for the same lazy getter, set and cleared within one synchronous call",
    },
  ],
  [
    "{value:void 0,enumerable:!1} :: _.value=new _(_) | _.value=void 0",
    {
      most: 1,
      why: "zod's reused property descriptor: filled, passed to defineProperty and emptied in one synchronous step",
    },
  ],
  [
    "{value:void 0,enumerable:!1} :: _.value=_ | _.value=void 0",
    {
      most: 1,
      why: "zod's reused descriptor for an error's issues: filled, passed to defineProperty and emptied in one synchronous step",
    },
  ],
  [
    "`captureStackTrace`in Error?Error:null :: _=null",
    {
      most: 1,
      why: "zod giving up stack traces where it can't set their limit: a fact of the runtime, the same for every call",
    },
  ],
  [
    "new WeakSet([Object.prototype,Error.prototype]) :: _.add(_)",
    {
      most: 2,
      why: "zod's marks on the error classes it has added methods to, keyed by their prototypes",
    },
  ],
  [
    "undefined :: _=_ | _=void 0",
    {
      most: 1,
      why: "zod's table of values being parsed, for cyclic input: set and cleared within one synchronous parse",
    },
  ],
  [
    "[] :: _.pop() | _.push(_)",
    {
      most: 1,
      why: "zod's stack for the same parse: pushed and popped within one synchronous parse",
    },
  ],
  [
    "globalThis.__zod_globalRegistry :: _.add(_,_[0]) | _.add(_,{description:_})",
    {
      most: 1,
      why: "zod's registry of schema metadata (`describe`, `meta`), keyed by schema objects the code defined",
    },
  ],
  [
    "new Set :: _.add(_)",
    {
      most: 1,
      why: "the expected error codes, filled as each error family is defined at load (shared/errors.ts)",
    },
  ],
  [
    "new Map :: _.set(_,_)",
    {
      most: 2,
      why: "the expected error codes' messages (shared/errors.ts), and postal-mime's text decoder for each charset label",
    },
  ],
  [
    "undefined :: _=new RegExp(String.raw`\\p{RGI_Emoji}`,`gv`) | _=null",
    {
      most: 1,
      why: "one constant pattern, built the first time it is needed (shared/chat.ts)",
    },
  ],
  [
    "new RegExp(_,`g`) :: _.lastIndex=0",
    {
      most: 1,
      why: "postal-mime resetting a constant pattern before it matches, within one synchronous loop",
    },
  ],
]);

/** The connectors the release ships, as built: their names and code. */
const builtSchema = z.array(
  z.object({
    manifest: z.object({ name: z.string() }),
    code: z.string(),
  })
);

/** An AST node, as read here: any of its fields. */
type Node = Record<string, unknown> & {
  type: string;
  start: number;
  end: number;
};

/**
 * Whether `value` is a program as eslint-scope reads one: oxc-parser's
 * AST is ESTree's, with the ranges asked for.
 */
const isProgram = (value: unknown): value is Parameters<typeof analyze>[0] =>
  typeof value === "object" &&
  value !== null &&
  Reflect.get(value, "type") === "Program";

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

/** `node`'s child nodes. */
const childrenOf = (node: Node): Node[] =>
  Object.entries(node).flatMap(([key, value]) =>
    key === "parent"
      ? []
      : (Array.isArray(value) ? value : [value]).filter((each) => isNode(each))
  );

/** Each node's parent, for the program under `root`. */
const parentsOf = (root: Node): Map<Node, Node> => {
  const parents = new Map<Node, Node>();
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    for (const child of childrenOf(node)) {
      parents.set(child, node);
      stack.push(child);
    }
  }
  return parents;
};

/** A collection's or an array's methods that change it. */
const changing = new Set([
  "set",
  "add",
  "delete",
  "clear",
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

/** How `variable` is made: its initializer, or what declares it. */
const madeBy = (
  variable: Variable,
  kindOf: (node: Node | undefined) => string
): string => {
  const [definition] = variable.defs;
  const declarator: unknown = definition?.node;
  if (!isNode(declarator)) {
    return "unknown";
  }
  if (declarator.type !== "VariableDeclarator") {
    return declarator.type;
  }
  const { init } = declarator;
  return isNode(init) ? kindOf(init) : "undefined";
};

/** What a connector's built code holds that a call could change, by kind. */
const stateIn = (code: string): Map<string, number> => {
  const parsed = parseSync("connector.js", code, {
    sourceType: "module",
    range: true,
    preserveParens: false,
  });
  const program: unknown = parsed.program;
  if (!isProgram(program) || !isNode(program)) {
    throw new TypeError("The connector didn't parse");
  }
  const root = program;
  const scopes = analyze(program, {
    ecmaVersion: 2024,
    sourceType: "module",
    fallback: "iteration",
  });
  const parents = parentsOf(root);
  const parentOf = (node: Node | undefined): Node | undefined =>
    node === undefined ? undefined : parents.get(node);
  const globals = new Set<unknown>(
    scopes.globalScope?.through.map(({ identifier }) => identifier)
  );

  /** `node`'s text, every name of the bundle's own read as `_`. */
  const kindOf = (node: Node | undefined): string => {
    if (node === undefined) {
      return "undefined";
    }
    const names: Node[] = [];
    const stack = [node];
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      const up = parentOf(at);
      const isKey =
        (up?.type === "MemberExpression" &&
          up.property === at &&
          up.computed !== true) ||
        (up?.type === "Property" &&
          up.key === at &&
          up.computed !== true &&
          up.shorthand !== true);
      if (at.type === "Identifier" && !isKey && !globals.has(at)) {
        names.push(at);
      }
      stack.push(...childrenOf(at));
    }
    let text = code.slice(node.start, node.end);
    for (const name of names.toSorted((a, b) => b.start - a.start)) {
      text = `${text.slice(0, name.start - node.start)}_${text.slice(name.end - node.start)}`;
    }
    return text;
  };

  /** Scopes whose code runs once, as the module loads. */
  const atLoad = new Set<Scope>();
  const runsAtLoad = (scope: Scope): boolean => {
    if (scope.type !== "function") {
      return true;
    }
    // A function called where it stands (an IIFE).
    const block: unknown = scope.block;
    const up = isNode(block) ? parentOf(block) : undefined;
    return up?.type === "CallExpression" && up.callee === block;
  };
  const module = scopes.globalScope?.childScopes[0];
  const pending: Scope[] = [];
  for (
    let scope: Scope | undefined = module;
    scope !== undefined;
    scope = pending.pop()
  ) {
    atLoad.add(scope);
    pending.push(...scope.childScopes.filter((child) => runsAtLoad(child)));
  }

  /** Whether `reference` is made inside a function that runs after load. */
  const fromCall = ({ from }: Reference, owner: Scope): boolean => {
    for (let scope: Scope | null = from; scope !== owner; scope = scope.upper) {
      if (scope === null) {
        return false;
      }
      if (scope.type === "function" && !atLoad.has(scope)) {
        return true;
      }
    }
    return false;
  };

  /** The expression that writes into `member` (`x.y = …`, `x.set(…)`), if one does. */
  const writeInto = (member: Node): Node | undefined => {
    const use = parentOf(member);
    const { property } = member;
    const written =
      (use?.type === "AssignmentExpression" && use.left === member) ||
      use?.type === "UpdateExpression" ||
      (use?.type === "UnaryExpression" && use.operator === "delete");
    const changed =
      use?.type === "CallExpression" &&
      use.callee === member &&
      member.computed !== true &&
      isNode(property) &&
      changing.has(String(property.name));
    return written || changed ? use : undefined;
  };

  /** The node `reference` changes its variable by, if it does. */
  const changeBy = (reference: Reference): Node | undefined => {
    const identifier: unknown = reference.identifier;
    if (!isNode(identifier)) {
      return undefined;
    }
    const up = parentOf(identifier);
    if (reference.isWrite()) {
      return up?.type === "VariableDeclarator" && up.id === identifier
        ? undefined
        : up;
    }
    return up?.type === "MemberExpression" && up.object === identifier
      ? writeInto(up)
      : undefined;
  };

  const found = new Map<string, number>();
  const count = (kind: string): void => {
    found.set(kind, (found.get(kind) ?? 0) + 1);
  };
  for (const scope of atLoad) {
    for (const variable of scope.variables) {
      const changes = new Set<string>();
      for (const reference of variable.references) {
        const change = fromCall(reference, scope)
          ? changeBy(reference)
          : undefined;
        if (change !== undefined) {
          changes.add(kindOf(change));
        }
      }
      if (changes.size > 0) {
        count(
          `${madeBy(variable, kindOf)} :: ${[...changes].toSorted().join(" | ")}`
        );
      }
    }
  }
  const stack: Node[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === "PropertyDefinition" && node.static === true) {
      count(`static field :: ${kindOf(node)}`);
    }
    const { left } = node;
    if (
      node.type === "AssignmentExpression" &&
      isNode(left) &&
      left.type === "MemberExpression" &&
      isNode(left.object) &&
      ["globalThis", "self", "global"].includes(String(left.object.name))
    ) {
      count(`globalThis :: ${kindOf(node)}`);
    }
    stack.push(...childrenOf(node));
  }
  return found;
};

describe("the release's built connectors", { timeout: 300_000 }, () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "connector-state-"));

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it("hold no state a call could change but what the list judged harmless", async () => {
    const file = path.join(scratch, "connectors.js");
    await buildConnectors(connectorEntries(), file);
    const source = readFileSync(file, "utf-8");
    const built = builtSchema.parse(
      JSON.parse(
        source.slice("export default ".length, source.lastIndexOf(";"))
      )
    );

    const over = built.flatMap(({ manifest, code }) =>
      [...stateIn(code)].flatMap(([kind, held]) =>
        held > (allowed.get(kind)?.most ?? 0)
          ? [`${manifest.name}: ${held} × ${kind}`]
          : []
      )
    );

    expect(built.length).toBeGreaterThan(0);
    expect(over).toStrictEqual([]);
  });
});
