import { truncate } from "@grasp-os/runtime/connector/names";
import { isRecord } from "@grasp-os/shared/json";
import { dereference, normalize, upgrade } from "@scalar/openapi-parser";

import { specMaxBytes, specTooLarge } from "./connector-check.ts";

// A spec's text as the document the generator reads (openapi.ts): parsed,
// upgraded to OpenAPI 3.1 and dereferenced by Scalar's parser, which runs
// no code made at run time and fetches nothing. A spec is not validated
// against OpenAPI's schema: that validator compiles the schema to code as it
// runs (Ajv), which the spec reader's isolate refuses. Instead, every part of
// the document the generator reads is checked here, before it is read: what
// is there has the type the generator takes, and every reference among them
// points at something in the spec, and not at itself. What is wrong is
// refused where it is, by its JSON Pointer, with what was expected there;
// what the generator never reads (examples, descriptions of a server, an
// extension) is never looked at.

/** A spec that can't be read at all. */
export class SpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecError";
  }
}

type Node = Readonly<Record<string, unknown>>;

/**
 * Where a value is in the document: its key in the part that holds it,
 * and where that part is; `undefined` is the document's root. Each part
 * links to the one that holds it, so going a level deeper copies nothing,
 * and the pointer is spelt out only when the spec is refused there.
 */
type Path = { readonly up: Path; readonly key: string | number } | undefined;

/** The document's root. */
const root: Path = undefined;

const child = (path: Path, key: string | number): Path => ({ up: path, key });

/** `path` as a JSON Pointer (RFC 6901): `/paths/~1deals/get`. */
const pointer = (path: Path): string => {
  const parts: string[] = [];
  for (let part = path; part !== undefined; part = part.up) {
    parts.push(
      `/${String(part.key).replaceAll("~", "~0").replaceAll("/", "~1")}`
    );
  }
  return parts.length === 0
    ? "the document's root"
    : parts.toReversed().join("");
};

/**
 * The value a `$ref` names by its fragment, a JSON Pointer, and where it
 * is, or undefined where there is none.
 */
const target = (
  document: Node,
  ref: string
): { value: unknown; path: Path } | undefined => {
  let fragment: string;
  try {
    fragment = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined;
  }
  if (fragment !== "" && !fragment.startsWith("/")) {
    return undefined;
  }
  let found: unknown = document;
  let path: Path = root;
  for (const encoded of fragment.split("/").slice(1)) {
    const key = encoded.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(found) && Object.hasOwn(found, key)) {
      found = found[Number(key)];
    } else if (isRecord(found) && Object.hasOwn(found, key)) {
      found = found[key];
    } else {
      return undefined;
    }
    path = child(path, key);
  }
  return { value: found, path };
};

/** Checks `node[key]` with `check`, where the node has it. */
const optional = (
  node: Node,
  key: string,
  path: Path,
  check: (value: unknown, at: Path) => void
): void => {
  if (Object.hasOwn(node, key) && node[key] !== undefined) {
    check(node[key], child(path, key));
  }
};

/**
 * What a Reference Object may hold beside its `$ref`: OpenAPI's summary
 * and description, which take the place of its target's.
 */
const besideReference = new Set(["$ref", "summary", "description"]);

/** The parts of a document read as each role, each checked once in it. */
type Role =
  | "item"
  | "operation"
  | "parameter"
  | "body"
  | "response"
  | "scheme"
  | "schema";

/**
 * Checks the parts of `document` the generator reads, following each
 * reference among them. A part reached twice in one role (a shared
 * schema, a recursive one) is checked once. `upgraded` says where the
 * document was upgraded to OpenAPI 3.1 from 2.0, whose parts it moved: a
 * place is then named as it is in the upgraded document.
 */
/** The schemas a schema's references went through to reach it, nearest first. */
type Chain = { readonly node: object; readonly up: Chain } | undefined;

const inChain = (chain: Chain, node: object): boolean => {
  for (let link = chain; link !== undefined; link = link.up) {
    if (link.node === node) {
      return true;
    }
  }
  return false;
};

/**
 * Checks the parts of `document` the generator reads, following each
 * reference among them. A part reached twice in one role (a shared
 * schema, a recursive one) is checked once. `upgraded` says where the
 * document was upgraded to OpenAPI 3.1 from 2.0, whose parts it moved: a
 * place is then named as it is in the upgraded document.
 *
 * Scalar's dereference resolves a `$ref` in any object but a map of names
 * (its reference-context.ts), and copies its target's keys only where the
 * object that refers lacks them: what stands beside a reference wins over
 * what it refers to. So a reference is taken only where OpenAPI has one,
 * with only what OpenAPI allows beside it (a schema's keywords beside a
 * schema's, which are checked as the schema's own, and a Path Item's
 * fields beside its own `$ref`), and a `$ref` in any other object the
 * generator reads is refused; a map's `$ref` key is a name like any other.
 */
const checker = (document: Node, upgraded: boolean) => {
  const checked = new Map<Role, WeakSet<object>>();
  const where = (path: Path): string =>
    upgraded
      ? `${truncate(pointer(path))} (of the spec as upgraded to OpenAPI 3.1)`
      : truncate(pointer(path));

  /** Refuses the spec where `path` holds something other than `expected`. */
  const wrong = (path: Path, expected: string): never => {
    throw new SpecError(
      `The spec isn't valid OpenAPI at ${where(path)}: expected ${expected}.`
    );
  };

  const text = (value: unknown, path: Path): void => {
    if (typeof value !== "string") {
      wrong(path, "text");
    }
  };

  /** What the reference `ref`, at `path`, points at, and where that is. */
  const step = (ref: unknown, path: Path): { value: unknown; path: Path } => {
    if (typeof ref !== "string") {
      return wrong(child(path, "$ref"), "a reference");
    }
    if (!ref.startsWith("#")) {
      throw new SpecError(
        `The spec's reference at ${where(path)} points outside the spec (${truncate(ref)}): a spec is read on its own, so everything it refers to must be in it.`
      );
    }
    const found = target(document, ref);
    if (found === undefined) {
      throw new SpecError(
        `The spec's reference at ${where(path)} points at ${truncate(ref)}, which isn't in the spec.`
      );
    }
    return found;
  };

  /** Refuses the reference at `path` as one that leads back to itself. */
  const loop = (path: Path, ref: unknown): never => {
    throw new SpecError(
      `The spec's reference at ${where(path)} refers back to itself (${truncate(String(ref))}).`
    );
  };

  /**
   * What `value` at `path` stands for, and where that is: where it is a
   * Reference Object, each reference followed, with nothing beside it but
   * a summary and a description.
   */
  const followed = (
    value: unknown,
    path: Path
  ): { value: unknown; path: Path } => {
    let current = { value, path };
    const seen = new Set<unknown>();
    while (isRecord(current.value) && Object.hasOwn(current.value, "$ref")) {
      const reference = current.value;
      for (const key of Object.keys(reference)) {
        if (!besideReference.has(key)) {
          throw new SpecError(
            `The spec's reference at ${where(current.path)} has ${JSON.stringify(truncate(key))} beside it: only a summary and a description may stand beside a reference.`
          );
        }
      }
      optional(reference, "summary", current.path, text);
      optional(reference, "description", current.path, text);
      if (seen.has(reference.$ref)) {
        loop(current.path, reference.$ref);
      }
      seen.add(reference.$ref);
      current = step(reference.$ref, current.path);
    }
    return current;
  };

  /** Whether `node` is yet to be checked as `role`, from now on as checked. */
  const first = (role: Role, node: object): boolean => {
    const done = checked.get(role) ?? new WeakSet();
    checked.set(role, done);
    if (done.has(node)) {
      return false;
    }
    done.add(node);
    return true;
  };

  /** An object where OpenAPI has no reference: one with a `$ref` is refused. */
  const object = (value: unknown, path: Path, expected = "an object"): Node => {
    if (!isRecord(value)) {
      return wrong(path, expected);
    }
    if (Object.hasOwn(value, "$ref")) {
      throw new SpecError(
        `The spec has a reference at ${where(path)}, where OpenAPI allows none.`
      );
    }
    return value;
  };

  const list = (value: unknown, path: Path): readonly unknown[] =>
    Array.isArray(value) ? value : wrong(path, "a list");

  /** `value` at `path`, its references followed, as an object, and where it is. */
  const resolved = (value: unknown, path: Path): { node: Node; at: Path } => {
    const found = followed(value, path);
    return { node: object(found.value, found.path), at: found.path };
  };

  const flag = (value: unknown, path: Path): void => {
    if (typeof value !== "boolean") {
      wrong(path, "true or false");
    }
  };

  /**
   * A map's values, each checked with `check`. Its keys are names, data
   * even where one is `$ref`: Scalar resolves no reference of a map's own.
   * Where `extended`, a key that starts with `x-` is an extension, not an
   * entry (OpenAPI's Paths and Responses Objects), and isn't looked at.
   */
  const entries = (
    value: unknown,
    path: Path,
    check: (each: unknown, at: Path) => void,
    extended = false
  ): void => {
    const map = isRecord(value) ? value : wrong(path, "an object");
    for (const [key, each] of Object.entries(map)) {
      if (!(extended && key.startsWith("x-"))) {
        check(each, child(path, key));
      }
    }
  };

  const items = (
    value: unknown,
    path: Path,
    check: (each: unknown, at: Path) => void
  ): void => {
    for (const [index, each] of list(value, path).entries()) {
      check(each, child(path, index));
    }
  };

  /**
   * A schema: true, false or an object, its parts schemas in turn. Its
   * reference is followed to a schema of its own; `chain` holds the
   * schemas whose references led here, so a loop of references alone is
   * refused, and a schema that holds itself (a tree's node) is not.
   */
  const schema = (value: unknown, path: Path, chain?: Chain): void => {
    if (typeof value === "boolean") {
      return;
    }
    if (!isRecord(value)) {
      wrong(path, "a schema");
      return;
    }
    const node = value;
    if (!first("schema", node)) {
      return;
    }
    if (Object.hasOwn(node, "$ref")) {
      const found = step(node.$ref, path);
      if (
        isRecord(found.value) &&
        (found.value === node || inChain(chain, found.value))
      ) {
        loop(path, node.$ref);
      }
      schema(found.value, found.path, { node, up: chain });
    }
    optional(node, "type", path, (type, at) => {
      if (
        typeof type !== "string" &&
        !(Array.isArray(type) && type.every((each) => typeof each === "string"))
      ) {
        wrong(at, "a type's name, or a list of them");
      }
    });
    optional(node, "properties", path, (properties, at) => {
      entries(properties, at, (each, eachAt) => {
        schema(each, eachAt);
      });
    });
    optional(node, "items", path, (each, at) => {
      schema(each, at);
    });
    optional(node, "additionalProperties", path, (each, at) => {
      schema(each, at);
    });
    for (const key of ["allOf", "oneOf", "anyOf"]) {
      optional(node, key, path, (members, at) => {
        items(members, at, (each, eachAt) => {
          schema(each, eachAt);
        });
      });
    }
    optional(node, "required", path, (names, at) => {
      items(names, at, text);
    });
    optional(node, "enum", path, (values, at) => {
      list(values, at);
    });
    optional(node, "format", path, text);
    optional(node, "readOnly", path, flag);
    optional(node, "writeOnly", path, flag);
  };

  /** Content by media type, each with the schema it may name. */
  const content = (value: unknown, path: Path): void => {
    entries(value, path, (media, at) => {
      optional(object(media, at), "schema", at, (each, eachAt) => {
        schema(each, eachAt);
      });
    });
  };

  const parameter = (value: unknown, path: Path): void => {
    const { node, at } = resolved(value, path);
    if (!first("parameter", node)) {
      return;
    }
    text(node.name, child(at, "name"));
    text(node.in, child(at, "in"));
    optional(node, "required", at, flag);
    optional(node, "schema", at, (each, eachAt) => {
      schema(each, eachAt);
    });
    optional(node, "content", at, content);
    optional(node, "style", at, text);
    optional(node, "explode", at, flag);
  };

  const parameters = (value: unknown, path: Path): void => {
    items(value, path, parameter);
  };

  const body = (value: unknown, path: Path): void => {
    const { node, at } = resolved(value, path);
    if (first("body", node)) {
      optional(node, "required", at, flag);
      optional(node, "content", at, content);
    }
  };

  const response = (value: unknown, path: Path): void => {
    const { node, at } = resolved(value, path);
    if (first("response", node)) {
      optional(node, "content", at, content);
    }
  };

  /** Security requirements: each a scheme's name to the scopes it needs. */
  const security = (value: unknown, path: Path): void => {
    items(value, path, (requirement, at) => {
      entries(requirement, at, (scopes, scopesAt) => {
        items(scopes, scopesAt, text);
      });
    });
  };

  const operation = (value: unknown, path: Path): void => {
    const node = object(value, path);
    if (!first("operation", node)) {
      return;
    }
    for (const key of ["operationId", "summary", "description"]) {
      optional(node, key, path, text);
    }
    optional(node, "parameters", path, parameters);
    optional(node, "requestBody", path, body);
    optional(node, "responses", path, (responses, at) => {
      entries(responses, at, response, true);
    });
    optional(node, "security", path, security);
  };

  /**
   * A Path Item, and the fields of it the generator reads (its parameters,
   * servers and operations) that it has, its own or by its `$ref`. That
   * `$ref` is a field of the Path Item's, not a Reference Object: it names
   * an item whose fields it takes where it has none of its own, as
   * Scalar's dereference does, so it may have fields beside it. Which one
   * counts where both have a field OpenAPI leaves undefined, so a field
   * the generator reads that both have is refused. `chain` holds the items
   * whose references led here.
   */
  const item = (
    value: unknown,
    path: Path,
    methods: readonly string[],
    chain: ReadonlySet<object> = new Set()
  ): ReadonlySet<string> => {
    const node = isRecord(value) ? value : wrong(path, "an object");
    if (first("item", node)) {
      optional(node, "parameters", path, parameters);
      for (const method of methods) {
        optional(node, method, path, operation);
      }
    }
    const own = new Set(
      ["parameters", "servers", ...methods].filter((key) =>
        Object.hasOwn(node, key)
      )
    );
    if (!Object.hasOwn(node, "$ref")) {
      return own;
    }
    const found = step(node.$ref, path);
    const led = new Set([...chain, node]);
    if (isRecord(found.value) && led.has(found.value)) {
      loop(path, node.$ref);
    }
    const theirs = item(found.value, found.path, methods, led);
    const both = [...own].find((key) => theirs.has(key));
    if (both !== undefined) {
      throw new SpecError(
        `The spec's path item at ${where(path)} has ${JSON.stringify(both)} of its own and from the item it refers to (${truncate(String(node.$ref))}): OpenAPI leaves which one counts undefined, so keep it in one of them.`
      );
    }
    return new Set([...own, ...theirs]);
  };

  const scheme = (value: unknown, path: Path): void => {
    const { node, at: schemeAt } = resolved(value, path);
    if (!first("scheme", node)) {
      return;
    }
    for (const key of ["type", "name", "in", "scheme"]) {
      optional(node, key, schemeAt, text);
    }
    optional(node, "flows", schemeAt, (flows, at) => {
      optional(object(flows, at), "authorizationCode", at, (flow, flowAt) => {
        const code = object(flow, flowAt);
        optional(code, "authorizationUrl", flowAt, text);
        optional(code, "tokenUrl", flowAt, text);
        optional(code, "scopes", flowAt, (scopes, scopesAt) => {
          entries(scopes, scopesAt, text);
        });
      });
    });
  };

  return (methods: readonly string[]): void => {
    const top = object(document, root);
    optional(top, "servers", root, (servers, at) => {
      items(servers, at, (server, serverAt) => {
        const node = object(server, serverAt);
        text(node.url, child(serverAt, "url"));
        optional(node, "variables", serverAt, (variables, variablesAt) => {
          entries(variables, variablesAt, (variable, variableAt) => {
            optional(object(variable, variableAt), "default", variableAt, text);
          });
        });
      });
    });
    optional(top, "security", root, security);
    optional(top, "components", root, (components, at) => {
      optional(
        object(components, at),
        "securitySchemes",
        at,
        (schemes, schemesAt) => {
          entries(schemes, schemesAt, scheme);
        }
      );
    });
    optional(top, "paths", root, (paths, at) => {
      entries(
        paths,
        at,
        (each, eachAt) => {
          item(each, eachAt, methods);
        },
        true
      );
    });
  };
};

/**
 * What a spec that outgrew a bound of the runtime itself is told: nested
 * deeper than the stack, or grown past the longest string or list it
 * holds (an alias expanded, a text joined). Undefined for any other error.
 */
const outgrown = (error: unknown): SpecError | undefined => {
  if (!(error instanceof RangeError)) {
    return undefined;
  }
  return new SpecError(
    error.message.includes("call stack")
      ? "The spec nests too deeply to read. Use a smaller spec, or one with only the operations the connector needs."
      : "The spec grows too large to read. Use a smaller spec, or one with only the operations the connector needs."
  );
};

/**
 * What stopped the parser or the upgrade, as the spec's refusal: both take
 * the vendor's text, or what it parsed to, before anything is checked, so
 * whatever stops them (YAML it can't read, an alias that expands without
 * end, a part of a 2.0 spec that isn't what 2.0 says) is a verdict on the
 * spec, said by `failed` and the first line of what stopped it.
 */
const unreadable = (error: unknown, failed: string): SpecError => {
  if (error instanceof SpecError) {
    return error;
  }
  const bound = outgrown(error);
  if (bound !== undefined) {
    return bound;
  }
  const said = (error instanceof Error ? error.message : String(error))
    .split("\n")[0]
    ?.trim()
    .replace(/:$/u, "");
  const told = said === undefined ? undefined : truncate(said);
  return new SpecError(
    `${failed}${told === undefined || told === "" ? "" : `: ${told}`}.`
  );
};

/**
 * Where the YAML reader stopped in a spec it threw `error` for ("line 3,
 * column 1"), when it says: its errors carry the position (`linePos`), and
 * their own words are the parser's, not a person's. None where it ran out
 * of room (`RESOURCE_EXHAUSTION`, its stack overflowed): that position is
 * where the engine's stack ended, nothing in the spec.
 */
const stoppedAt = (error: unknown): string | undefined => {
  if (!isRecord(error) || error.code === "RESOURCE_EXHAUSTION") {
    return undefined;
  }
  const positions: unknown = error.linePos;
  const start: unknown = Array.isArray(positions) ? positions[0] : undefined;
  return isRecord(start) &&
    typeof start.line === "number" &&
    typeof start.col === "number"
    ? `line ${start.line}, column ${start.col}`
    : undefined;
};

/** What a spec that is neither JSON nor YAML is told, and where it stops. */
const notJsonOrYaml = (where?: string): SpecError =>
  new SpecError(
    `The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again.${where === undefined ? "" : ` It stops making sense at ${where}.`}`
  );

/**
 * The spec in `input` as a document: upgraded to OpenAPI 3.1, every part
 * the generator reads checked, under any of `methods`' names (lowercase),
 * and every reference resolved. Throws `SpecError` for one that can't be
 * read so; anything else it throws is no verdict on the spec.
 */
export const documentOf = (input: string, methods: readonly string[]): Node => {
  if (new TextEncoder().encode(input).byteLength > specMaxBytes) {
    throw new SpecError(specTooLarge);
  }
  let parsed: unknown;
  try {
    parsed = normalize(input);
  } catch (error) {
    throw outgrown(error) ?? notJsonOrYaml(stoppedAt(error));
  }
  // Malformed JSON reads as nothing, as an empty text does.
  if (!isRecord(parsed)) {
    throw notJsonOrYaml();
  }
  // Read before the upgrade, which rewrites the document in place.
  const fromTwo = typeof parsed.swagger === "string";
  let upgraded: ReturnType<typeof upgrade>;
  try {
    upgraded = upgrade(parsed);
  } catch (error) {
    throw unreadable(error, "The spec can't be read as OpenAPI 3.1");
  }
  const { specification, version } = upgraded;
  if (version === undefined || !isRecord(specification)) {
    throw new SpecError("The spec's OpenAPI version isn't one read here.");
  }
  // Checked, the document holds what the generator reads as it reads it:
  // past here only the check's refusal and a bound of the runtime outgrown
  // (`outgrown`) are the spec's. Anything else thrown is a fault of the reader,
  // and is thrown on.
  try {
    checker(specification, fromTwo)(methods);
    const { schema } = dereference(specification);
    if (!isRecord(schema)) {
      throw new SpecError("The spec's references can't be resolved.");
    }
    return schema;
  } catch (error) {
    throw outgrown(error) ?? error;
  }
};
