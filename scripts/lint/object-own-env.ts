/**
 * object-own-env (core): a Durable Object's own env is the one its
 * constructor makes with `objectEnv` (apps/core/src/durable-objects.ts),
 * which refuses a stub of the object itself. The runtime hands every
 * object one shared env, so the guard holds only through that one. This
 * rule closes the two ways to lose it:
 *
 * - The constructor of an object's class (one that extends another and
 *   takes `(ctx: DurableObjectState, env)`) hands `env` only to `super(…)`
 *   or `objectEnv(…)`. Anything else gets the shared env, unguarded: read
 *   `this.env` instead. A class of no base that takes the same, such as an
 *   object's outbox, is given the object's own env by the object.
 * - A spread of an env (`{ ...env }`, `{ ...this.env }`) copies its
 *   bindings and drops whose it is.
 */

interface Node {
  type: string;
  name?: string;
  kind?: string;
  computed?: boolean;
  key?: Node;
  value?: Node;
  object?: Node;
  property?: Node;
  callee?: Node;
  argument?: Node;
  params?: Node[];
  parent?: Node;
  superClass?: Node | null;
  typeAnnotation?: Node;
  typeName?: Node;
  [key: string]: unknown;
}

interface Context {
  report: (report: { node: Node; messageId: string }) => void;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

/** Every node under `node`, each with its parent. */
const walk = (node: Node, visit: (child: Node, parent: Node) => void): void => {
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") {
      continue;
    }
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) {
        visit(child, node);
        walk(child, visit);
      }
    }
  }
};

/** Whether `node` is a parameter declared `DurableObjectState`. */
const isState = (node: Node | undefined): boolean =>
  node?.typeAnnotation?.typeAnnotation?.typeName?.name === "DurableObjectState";

/** Whether `node`, under `parent`, reads its variable: not a property's name (a shorthand's value is read). */
const readsVariable = (node: Node, parent: Node): boolean =>
  !(
    (parent.type === "MemberExpression" &&
      parent.property === node &&
      parent.computed !== true) ||
    (parent.type === "Property" &&
      parent.key === node &&
      parent.value !== node &&
      parent.computed !== true)
  );

/** Whether `parent` is a call that may take the raw env: `super(…)` or `objectEnv(…)`. */
const takesRawEnv = (parent: Node): boolean =>
  parent.type === "CallExpression" &&
  (parent.callee?.type === "Super" || parent.callee?.name === "objectEnv");

/** Whether `node` is an env: a variable named `env`, or `this.env`. */
const isEnv = (node: Node | undefined): boolean =>
  node?.name === "env" ||
  (node?.type === "MemberExpression" &&
    node.object?.type === "ThisExpression" &&
    node.property?.name === "env");

export const objectOwnEnv = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A Durable Object uses its own env (objectEnv), never the runtime's shared one or a copy.",
    },
    messages: {
      rawEnv:
        "Hand a Durable Object's constructor `env` only to `super(…)` or `objectEnv(…)`: anywhere else it is the runtime's shared env, which doesn't refuse a stub of the object itself. Read `this.env`.",
      spread:
        "Don't spread an env: the copy drops whose it is (durable-objects.ts `objectEnv`), so it no longer refuses a stub of the object itself. Pass the env itself.",
    },
    schema: [],
  },
  create: (context: Context) => ({
    MethodDefinition: (node: Node): void => {
      const constructor = node.value;
      const [state, env] = constructor?.params ?? [];
      if (
        node.kind !== "constructor" ||
        node.parent?.parent?.superClass === undefined ||
        node.parent.parent.superClass === null ||
        constructor === undefined ||
        !isState(state) ||
        env?.type !== "Identifier"
      ) {
        return;
      }
      walk(constructor, (child, parent) => {
        if (
          child.type === "Identifier" &&
          child !== env &&
          child.name === env.name &&
          readsVariable(child, parent) &&
          !takesRawEnv(parent)
        ) {
          context.report({ node: child, messageId: "rawEnv" });
        }
      });
    },
    SpreadElement: (node: Node): void => {
      if (isEnv(node.argument)) {
        context.report({ node, messageId: "spread" });
      }
    },
  }),
};
