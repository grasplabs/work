// The checker and the formula editor use the same call signatures. Keep
// these independent of the parser so suggestions need no WebAssembly.

interface Arity {
  readonly min: number;
  readonly max: number;
}

interface CallbackMethod extends Arity {
  /** A callback may omit any trailing parameters. */
  readonly parameters: readonly ("accumulator" | "item" | "index" | "list")[];
  readonly example: string;
}

const itemCallback: CallbackMethod = {
  min: 1,
  max: 1,
  parameters: ["item", "index", "list"],
  example: "(item, index, list) => expression",
};

/** Only the first argument can be a callback. */
export const callbackMethods: ReadonlyMap<string, CallbackMethod> = new Map<
  string,
  CallbackMethod
>([
  ["map", itemCallback],
  ["filter", itemCallback],
  ["some", itemCallback],
  ["every", itemCallback],
  ["find", itemCallback],
  ["findIndex", itemCallback],
  ["flatMap", itemCallback],
  [
    "reduce",
    {
      min: 2,
      max: 2,
      parameters: ["accumulator", "item", "index", "list"],
      example: "(acc, item, index, list) => expression, initialValue",
    },
  ],
  [
    "toSorted",
    {
      min: 0,
      max: 1,
      parameters: ["item", "item"],
      example: "(a, b) => a - b",
    },
  ],
]);

/** The checker and completions agree on both the call and its first argument. */
export const acceptsCallback = (
  rule: CallbackMethod,
  count: number,
  parameters?: number
): boolean => {
  if (count === 0) {
    return rule.min === 0;
  }
  return (
    count >= rule.min &&
    count <= rule.max &&
    parameters !== undefined &&
    parameters <= rule.parameters.length
  );
};

interface Builtin extends Arity {
  readonly gives:
    | "number"
    | "string"
    | "boolean"
    | "texts"
    | "array"
    | "optionalText"
    | "unknown";
  readonly helper?: "parse" | "parseDate";
}

const one = { min: 1, max: 1 };
const numeric = { ...one, gives: "number" } as const;
const variadic = { ...numeric, max: Infinity };

/** Only direct calls by these exact names can use a global. */
export const builtins = {
  "JSON.stringify": { ...one, gives: "optionalText" },
  "JSON.parse": { ...one, gives: "unknown", helper: "parse" },
  "Math.round": numeric,
  "Math.floor": numeric,
  "Math.ceil": numeric,
  "Math.abs": numeric,
  "Math.trunc": numeric,
  "Math.min": variadic,
  "Math.max": variadic,
  "Object.keys": { ...one, gives: "texts" },
  "Object.values": { ...one, gives: "array" },
  "Object.entries": { ...one, gives: "array" },
  "Array.isArray": { ...one, gives: "boolean" },
  "Date.parse": { ...numeric, helper: "parseDate" },
  "Date.UTC": { ...numeric, min: 2, max: 7 },
  Number: numeric,
  String: { ...one, gives: "string" },
  Boolean: { ...one, gives: "boolean" },
} as const satisfies Record<string, Builtin>;

export type BuiltinName = keyof typeof builtins;

export const isBuiltin = (name: string): name is BuiltinName =>
  Object.hasOwn(builtins, name);

export const builtinOf = (name: string): Builtin | undefined =>
  isBuiltin(name) ? builtins[name] : undefined;
