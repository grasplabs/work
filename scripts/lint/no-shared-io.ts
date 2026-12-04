/**
 * no-shared-io (Worker code): module scope is shared by every request and
 * every Durable Object an isolate serves, so it holds plain data only. A
 * promise, stream, stub, response or abort controller belongs to the
 * request or object that made it: another that awaits or uses it hangs, or
 * fails with "Cannot perform I/O on behalf of a different request" (or
 * "… Durable Object"), and one whose maker was cancelled never settles for
 * anyone. Work that requests share goes through plain records each polls
 * on its own timer (@grasp-os/shared/shared-runs); state of one object
 * lives in its instance.
 *
 * At module top level it refuses:
 *
 * - a variable whose type names one (`Promise`, `Response`, a stream, a
 *   stub, an `AbortController`…), itself or as what a collection holds
 *   (a weak collection's keys only find what it holds, so they pass, as
 *   does what a function type takes or returns);
 * - a variable made one: `new Promise(…)`, `new AbortController()`,
 *   `Promise.resolve()`, `fetch(…)`, `import(…)`, `….then(…)`, an async
 *   function called at once;
 * - such a value put in a module-scope variable from anywhere: assigned
 *   (`=`, `??=`, `||=`, `&&=`) or added (`.set`, `.add`, `.push`).
 *
 * Types are read as written: a value whose type the code doesn't spell is
 * for review. Not caught: a type alias of one, a module variable with no
 * type holding a named async function's result, a member assigned one
 * (`holder.pending = fetch(…)`), and a class's static field.
 */

interface Node {
  type: string;
  name?: string;
  operator?: string;
  async?: boolean;
  computed?: boolean;
  id?: Node;
  init?: Node | null;
  left?: Node;
  right?: Node;
  callee?: Node;
  object?: Node;
  property?: Node;
  arguments?: Node[];
  declarations?: Node[];
  declaration?: Node | null;
  typeAnnotation?: Node;
  typeArguments?: Node | null;
  parent?: Node;
  [key: string]: unknown;
}

interface Scope {
  set: Map<string, { defs: { type: string; node: Node }[] }>;
  upper: Scope | null;
}

interface Context {
  report: (report: { node: Node; messageId: string }) => void;
  sourceCode: { getScope: (node: Node) => Scope };
}

/** Types whose values are bound to the request or object that made them. */
const ioTypes = new Set([
  "Promise",
  "PromiseLike",
  "Response",
  "Request",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "AbortController",
  "AbortSignal",
  "WebSocket",
  "DurableObjectStub",
  "Fetcher",
  "Stub",
]);

/** Classes whose instances are, by `new`. */
const ioClasses = new Set([
  "Promise",
  "AbortController",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "Request",
  "Response",
  "WebSocket",
]);

/** Collections whose type arguments say what they hold. */
const collections = new Set(["Map", "Set", "WeakMap", "WeakSet", "Array"]);

/** A promise's own methods, each of which makes another. */
const chained = new Set(["then", "catch", "finally"]);

/** A collection's methods that keep what they are given. */
const keeping = new Set(["set", "add", "push", "unshift"]);

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

/**
 * Types that say what a function takes or gives, not what a variable
 * holds: a function that returns a promise is plain code.
 */
const functionTypes = new Set([
  "TSFunctionType",
  "TSConstructorType",
  "TSMethodSignature",
  "TSCallSignatureDeclaration",
  "TSConstructSignatureDeclaration",
]);

/** A type reference's name, its last part where qualified (`Rpc.Stub`: `Stub`). */
const lastNameOf = (node: Node): string => {
  const named: unknown = Reflect.get(node, "typeName");
  if (!isNode(named)) {
    return "";
  }
  const last: unknown =
    named.type === "TSQualifiedName" ? Reflect.get(named, "right") : named;
  return isNode(last) ? (last.name ?? "") : "";
};

/** Readonly views of collections, read as the collections they view. */
const readonlyViews = new Set(["ReadonlyMap", "ReadonlySet"]);

/**
 * Whether a type under `node` names one of {@link ioTypes}, outside function
 * types; a collection's by what it holds (`holdsIo`), wherever it stands (in
 * a union, an array, another type's arguments).
 */
const namesIoType = (node: Node | null | undefined): boolean => {
  if (node === null || node === undefined || functionTypes.has(node.type)) {
    return false;
  }
  if (node.type === "TSTypeReference") {
    const name = lastNameOf(node);
    if (ioTypes.has(name)) {
      return true;
    }
    if (collections.has(name) || readonlyViews.has(name)) {
      // oxlint-disable-next-line no-use-before-define -- the two read each other
      return holdsIo(name.replace(/^Readonly/u, ""), node.typeArguments);
    }
  }
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "parent" &&
      (Array.isArray(value) ? value : [value]).some(
        (child) => isNode(child) && namesIoType(child)
      )
  );
};

/**
 * Whether a collection `name` of `typeArguments` holds a value bound to
 * its maker. A weak collection's keys only find what it keeps, by the
 * value's identity, for whoever holds the key: what it keeps is what
 * counts.
 */
const holdsIo = (name: string, typeArguments: Node | null | undefined) => {
  if (!collections.has(name) || name === "WeakSet") {
    return false;
  }
  const params: unknown = typeArguments?.params;
  const held =
    name === "WeakMap" && Array.isArray(params)
      ? params.slice(1)
      : [typeArguments];
  return held.some((type) => isNode(type) && namesIoType(type));
};

/** Whether `callee`, called, makes a value bound to its maker. */
const callMakesIo = (callee: Node | undefined): boolean => {
  if (callee?.type === "Identifier") {
    return callee.name === "fetch";
  }
  if (
    callee?.type === "ArrowFunctionExpression" ||
    callee?.type === "FunctionExpression"
  ) {
    return callee.async === true;
  }
  return (
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    (callee.object?.name === "Promise" ||
      chained.has(callee.property?.name ?? ""))
  );
};

/** Whether `node` is a value bound to its maker (see above). */
const isIoValue = (node: Node | null | undefined): boolean => {
  if (node?.type === "ImportExpression") {
    return true;
  }
  if (node?.type === "NewExpression") {
    const name = node.callee?.name ?? "";
    return ioClasses.has(name) || holdsIo(name, node.typeArguments);
  }
  return node?.type === "CallExpression" && callMakesIo(node.callee);
};

/** Whether `node` is a statement of the module itself, an export's too. */
const atTopLevel = (node: Node | undefined): boolean =>
  node?.parent?.type === "Program" ||
  (node?.parent?.type === "ExportNamedDeclaration" &&
    node.parent.parent?.type === "Program");

/** Whether `node`, an identifier, names a variable declared at module top level. */
const isModuleVariable = (
  context: Context,
  node: Node | undefined
): boolean => {
  if (node?.type !== "Identifier" || node.name === undefined) {
    return false;
  }
  for (
    let scope: Scope | null = context.sourceCode.getScope(node);
    scope !== null;
    scope = scope.upper
  ) {
    const variable = scope.set.get(node.name);
    if (variable !== undefined) {
      return variable.defs.some(
        ({ type, node: declarator }) =>
          type === "Variable" && atTopLevel(declarator.parent)
      );
    }
  }
  return false;
};

/** Assignments that put their right side in their left. */
const assigning = new Set(["=", "??=", "||=", "&&="]);

export const noSharedIo = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Module scope holds plain data only: no promise, stream, stub, response or abort controller another request or object could reach.",
    },
    messages: {
      ioType:
        "Module scope is shared by every request and Durable Object of the isolate: keep plain data there. A promise, stream, stub, response or abort controller belongs to the request or object that made it, and another that awaits or uses it hangs or fails. Keep it in the object's instance or the request, or share plain records (@grasp-os/shared/shared-runs).",
      ioValue:
        "This puts a promise, stream, stub, response or abort controller in module scope, which every request and Durable Object of the isolate shares: another that awaits or uses it hangs or fails. Keep it in the object's instance or the request, or share plain records (@grasp-os/shared/shared-runs).",
    },
    schema: [],
  },
  create: (context: Context) => ({
    VariableDeclaration: (node: Node): void => {
      if (!atTopLevel(node)) {
        return;
      }
      for (const declarator of node.declarations ?? []) {
        if (namesIoType(declarator.id?.typeAnnotation?.typeAnnotation)) {
          context.report({ node: declarator, messageId: "ioType" });
        } else if (isIoValue(declarator.init)) {
          context.report({ node: declarator, messageId: "ioValue" });
        }
      }
    },
    AssignmentExpression: (node: Node): void => {
      if (
        assigning.has(node.operator ?? "") &&
        isIoValue(node.right) &&
        isModuleVariable(context, node.left)
      ) {
        context.report({ node, messageId: "ioValue" });
      }
    },
    CallExpression: (node: Node): void => {
      const { callee } = node;
      if (
        callee?.type === "MemberExpression" &&
        callee.computed !== true &&
        keeping.has(callee.property?.name ?? "") &&
        (node.arguments ?? []).some((argument) => isIoValue(argument)) &&
        isModuleVariable(context, callee.object)
      ) {
        context.report({ node, messageId: "ioValue" });
      }
    },
  }),
};
