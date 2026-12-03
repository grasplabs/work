/**
 * no-module-state (connector code): a native connector's isolate serves
 * every call of that connector in an organization, every person's
 * (apps/connect/src/connector-isolate.ts). What one call leaves in module
 * scope, the next call reads, whoever makes it: a cache of one person's
 * mailbox page served to another. So code that runs in that isolate keeps
 * nothing in module scope once it has loaded: a stricter variant of
 * no-shared-io, which keeps out only what is bound to a request.
 *
 * It refuses:
 *
 * - a `let` or `var` at module top level: a binding meant to change;
 * - from inside a function, any write to a module-scope binding, imported
 *   ones too: assigned (`=`, `+=`, `??=`…), counted (`++`, `--`), a
 *   member or index of it written or deleted (`cache.page = …`,
 *   `seen[id] = …`, `delete seen[id]`), or changed by a collection's own
 *   method (`.set`, `.add`, `.push`, `.delete`, `.clear`…);
 * - a write to a member of `globalThis` anywhere.
 *
 * What a module builds as it loads, from its own code, passes: a constant
 * table, a map of its tools. State a call needs lives in the call (its
 * arguments, its closures). What is built once from code alone, lazily, is
 * for review with an explicit disable and its reason. Not caught: a write
 * through an alias (`const own = cache; own.set(…)`) or a value handed to
 * a function that writes it; the built bundles' scan
 * (apps/connect/connector-state.test.ts) reads those.
 */

interface Node {
  type: string;
  name?: string;
  kind?: string;
  operator?: string;
  computed?: boolean;
  object?: Node;
  property?: Node;
  callee?: Node;
  left?: Node;
  argument?: Node;
  parent?: Node | null;
  [key: string]: unknown;
}

interface Scope {
  type: string;
  set: Map<string, unknown>;
  upper: Scope | null;
}

interface Context {
  report: (report: {
    node: Node;
    messageId: string;
    data?: Record<string, string>;
  }) => void;
  sourceCode: { getScope: (node: Node) => Scope };
}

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

/** Nodes that start a function's own code. */
const functions = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/** The names `globalThis` goes by. */
const globalNames = new Set(["globalThis", "self", "global"]);

/** Whether `node` runs inside a function, not as its module loads. */
const inFunction = (node: Node): boolean => {
  for (let at = node.parent; at !== undefined && at !== null; at = at.parent) {
    if (functions.has(at.type)) {
      return true;
    }
  }
  return false;
};

/** The identifier a member chain starts from (`a` of `a.b[c].d`). */
const rootOf = (node: Node | undefined): Node | undefined => {
  let at = node;
  while (at?.type === "MemberExpression") {
    at = at.object;
  }
  return at?.type === "Identifier" ? at : undefined;
};

/** Whether `node`, an identifier, names a binding of the module's scope. */
const isModuleBinding = (context: Context, node: Node | undefined): boolean => {
  if (node?.type !== "Identifier" || node.name === undefined) {
    return false;
  }
  for (
    let scope: Scope | null = context.sourceCode.getScope(node);
    scope !== null;
    scope = scope.upper
  ) {
    if (scope.set.has(node.name)) {
      return scope.type === "module";
    }
  }
  return false;
};

/** Whether `node` is a member of `globalThis` (`globalThis.x`). */
const isGlobalMember = (node: Node | undefined): boolean =>
  node?.type === "MemberExpression" &&
  globalNames.has(rootOf(node)?.name ?? "");

/** What a write to `target` changes, for the message: its binding's name. */
const written = (context: Context, target: Node | undefined) => {
  const root = target?.type === "Identifier" ? target : rootOf(target);
  return root !== undefined && isModuleBinding(context, root)
    ? root.name
    : undefined;
};

export const noModuleState = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Connector code keeps nothing in module scope: its isolate serves every person's calls.",
    },
    messages: {
      changingBinding:
        "A connector's isolate serves every person's calls of it, so module scope holds only what the module builds as it loads: no `let` or `var` there. Keep what a call needs in the call.",
      moduleWrite:
        "This changes `{{name}}`, in module scope, from inside a function: a connector's isolate serves every person's calls, so the next call, whoever's, reads it. Keep what a call needs in the call.",
      globalWrite:
        "This writes to `globalThis`, which every call of a connector's isolate shares, whoever's. Keep what a call needs in the call.",
    },
    schema: [],
  },
  create: (context: Context) => {
    const check = (node: Node, target: Node | undefined): void => {
      if (isGlobalMember(target)) {
        context.report({ node, messageId: "globalWrite" });
        return;
      }
      if (!inFunction(node)) {
        return;
      }
      const name = written(context, target);
      if (name !== undefined) {
        context.report({ node, messageId: "moduleWrite", data: { name } });
      }
    };
    return {
      VariableDeclaration: (node: Node): void => {
        if (
          (node.kind === "let" || node.kind === "var") &&
          (node.parent?.type === "Program" ||
            (node.parent?.type === "ExportNamedDeclaration" &&
              node.parent.parent?.type === "Program"))
        ) {
          context.report({ node, messageId: "changingBinding" });
        }
      },
      AssignmentExpression: (node: Node): void => {
        check(node, node.left);
      },
      UpdateExpression: (node: Node): void => {
        check(node, node.argument);
      },
      UnaryExpression: (node: Node): void => {
        if (
          node.operator === "delete" &&
          node.argument?.type === "MemberExpression"
        ) {
          check(node, node.argument);
        }
      },
      CallExpression: (node: Node): void => {
        const { callee } = node;
        if (
          callee?.type === "MemberExpression" &&
          callee.computed !== true &&
          changing.has(callee.property?.name ?? "")
        ) {
          check(node, callee.object);
        }
      },
    };
  },
};
