import { isRecord } from "@grasp-os/shared/json";
import { dereference, normalize, upgrade } from "@scalar/openapi-parser";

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

/** The largest spec read: the largest public ones are about 7 MB. */
export const specMaxBytes = 16 * 1024 * 1024;

/** A spec that can't be read at all. */
export class SpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecError";
  }
}

type Node = Readonly<Record<string, unknown>>;

/** Where a value is in the document, part by part. */
type Path = readonly (string | number)[];

/** `path` as a JSON Pointer (RFC 6901): `/paths/~1deals/get`. */
const pointer = (path: Path): string =>
  path
    .map(
      (part) => `/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`
    )
    .join("");

/**
 * The value a `$ref` names by its fragment, and where it is, or undefined
 * where there is none.
 */
const target = (
  document: Node,
  ref: string
): { value: unknown; path: Path } | undefined => {
  let parts: string[];
  try {
    parts = decodeURIComponent(ref.slice(1))
      .split("/")
      .slice(1)
      .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  } catch {
    return undefined;
  }
  let found: unknown = document;
  for (const key of parts) {
    if (Array.isArray(found) && Object.hasOwn(found, key)) {
      found = found[Number(key)];
    } else if (isRecord(found) && Object.hasOwn(found, key)) {
      found = found[key];
    } else {
      return undefined;
    }
  }
  return { value: found, path: parts };
};

/** Checks `node[key]` with `check`, where the node has it. */
const optional = (
  node: Node,
  key: string,
  path: Path,
  check: (value: unknown, at: Path) => void
): void => {
  if (node[key] !== undefined) {
    check(node[key], [...path, key]);
  }
};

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
const checker = (document: Node, upgraded: boolean) => {
  const checked = new Map<Role, WeakSet<object>>();
  const where = (path: Path): string =>
    upgraded
      ? `${pointer(path)} (of the spec as upgraded to OpenAPI 3.1)`
      : pointer(path);

  /** Refuses the spec where `path` holds something other than `expected`. */
  const wrong = (path: Path, expected: string): never => {
    throw new SpecError(
      `The spec isn't valid OpenAPI at ${where(path)}: expected ${expected}.`
    );
  };

  /** What `value` at `path` stands for, and where that is, its references followed. */
  const followed = (
    value: unknown,
    path: Path
  ): { value: unknown; path: Path } => {
    let current = { value, path };
    const seen = new Set<string>();
    while (isRecord(current.value) && current.value.$ref !== undefined) {
      const ref = current.value.$ref;
      if (typeof ref !== "string") {
        return wrong([...current.path, "$ref"], "a reference");
      }
      if (!ref.startsWith("#")) {
        throw new SpecError(
          `The spec's reference at ${where(current.path)} points outside the spec (${ref}): a spec is read on its own, so everything it refers to must be in it.`
        );
      }
      if (seen.has(ref)) {
        throw new SpecError(
          `The spec's reference at ${where(current.path)} refers back to itself (${ref}).`
        );
      }
      seen.add(ref);
      const found = target(document, ref);
      if (found === undefined) {
        throw new SpecError(
          `The spec's reference at ${where(current.path)} points at ${ref}, which isn't in the spec.`
        );
      }
      current = found;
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

  const object = (value: unknown, path: Path, expected = "an object"): Node =>
    isRecord(value) ? value : wrong(path, expected);

  const list = (value: unknown, path: Path): readonly unknown[] =>
    Array.isArray(value) ? value : wrong(path, "a list");

  /** `value` at `path`, its references followed, as an object, and where it is. */
  const resolved = (value: unknown, path: Path): { node: Node; at: Path } => {
    const found = followed(value, path);
    return { node: object(found.value, found.path), at: found.path };
  };

  const text = (value: unknown, path: Path): void => {
    if (typeof value !== "string") {
      wrong(path, "text");
    }
  };

  const flag = (value: unknown, path: Path): void => {
    if (typeof value !== "boolean") {
      wrong(path, "true or false");
    }
  };

  const entries = (
    value: unknown,
    path: Path,
    check: (each: unknown, at: Path) => void
  ): void => {
    for (const [key, each] of Object.entries(object(value, path))) {
      check(each, [...path, key]);
    }
  };

  const items = (
    value: unknown,
    path: Path,
    check: (each: unknown, at: Path) => void
  ): void => {
    for (const [index, each] of list(value, path).entries()) {
      check(each, [...path, index]);
    }
  };

  /** A schema: true, false or an object, its parts schemas in turn. */
  const schema = (value: unknown, path: Path): void => {
    if (typeof value === "boolean") {
      return;
    }
    const node = object(value, path, "a schema");
    if (!first("schema", node)) {
      return;
    }
    if (node.$ref !== undefined) {
      const found = followed({ $ref: node.$ref }, path);
      schema(found.value, found.path);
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
      entries(properties, at, schema);
    });
    optional(node, "items", path, schema);
    optional(node, "additionalProperties", path, schema);
    for (const key of ["allOf", "oneOf", "anyOf"]) {
      optional(node, key, path, (members, at) => {
        items(members, at, schema);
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
      optional(object(media, at), "schema", at, schema);
    });
  };

  const parameter = (value: unknown, path: Path): void => {
    const { node, at } = resolved(value, path);
    if (!first("parameter", node)) {
      return;
    }
    text(node.name, [...at, "name"]);
    text(node.in, [...at, "in"]);
    optional(node, "required", at, flag);
    optional(node, "schema", at, schema);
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
      entries(responses, at, response);
    });
    optional(node, "security", path, security);
  };

  const item = (
    value: unknown,
    path: Path,
    methods: readonly string[]
  ): void => {
    const { node, at } = resolved(value, path);
    if (!first("item", node)) {
      return;
    }
    optional(node, "parameters", at, parameters);
    for (const method of methods) {
      optional(node, method, at, operation);
    }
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
    optional(document, "servers", [], (servers, at) => {
      items(servers, at, (server, serverAt) => {
        const node = object(server, serverAt);
        text(node.url, [...serverAt, "url"]);
        optional(node, "variables", serverAt, (variables, variablesAt) => {
          entries(variables, variablesAt, (variable, variableAt) => {
            optional(object(variable, variableAt), "default", variableAt, text);
          });
        });
      });
    });
    optional(document, "security", [], security);
    optional(document, "components", [], (components, at) => {
      optional(
        object(components, at),
        "securitySchemes",
        at,
        (schemes, schemesAt) => {
          entries(schemes, schemesAt, scheme);
        }
      );
    });
    optional(document, "paths", [], (paths, at) => {
      entries(paths, at, (each, eachAt) => {
        item(each, eachAt, methods);
      });
    });
  };
};

/**
 * What stopped a step of reading a spec's text, as the spec's refusal: the
 * text is a vendor's, so whatever stops the parser or the upgrade (YAML it
 * can't read, an alias that expands without end, nesting deeper than the
 * stack) is a verdict on the spec, said by `failed` and the first line of
 * what stopped it.
 */
const refusalOf = (error: unknown, failed: string): SpecError => {
  if (error instanceof SpecError) {
    return error;
  }
  if (error instanceof RangeError) {
    return new SpecError(
      "The spec nests too deeply to read. Use a smaller spec, or one with only the operations the connector needs."
    );
  }
  const said = (error instanceof Error ? error.message : String(error))
    .split("\n")[0]
    ?.trim()
    .replace(/:$/u, "");
  return new SpecError(
    `${failed}${said === undefined || said === "" ? "" : `: ${said}`}.`
  );
};

/**
 * The spec in `input` as a document: upgraded to OpenAPI 3.1, every part
 * the generator reads checked, under any of `methods`' names (lowercase),
 * and every reference resolved. Throws `SpecError` for one that can't be
 * read so.
 */
export const documentOf = (input: string, methods: readonly string[]): Node => {
  if (new TextEncoder().encode(input).byteLength > specMaxBytes) {
    throw new SpecError("The spec is larger than 16 MiB.");
  }
  let parsed: unknown;
  try {
    parsed = normalize(input);
  } catch (error) {
    throw refusalOf(error, "The spec can't be read as JSON or YAML");
  }
  if (!isRecord(parsed)) {
    throw new SpecError(
      "The spec can't be read as JSON or YAML: it holds no object."
    );
  }
  // Read before the upgrade, which rewrites the document in place.
  const fromTwo = typeof parsed.swagger === "string";
  let upgraded: ReturnType<typeof upgrade>;
  try {
    upgraded = upgrade(parsed);
  } catch (error) {
    throw refusalOf(error, "The spec can't be read as OpenAPI 3.1");
  }
  const { specification, version } = upgraded;
  if (version === undefined || !isRecord(specification)) {
    throw new SpecError("The spec's OpenAPI version isn't one read here.");
  }
  try {
    checker(specification, fromTwo)(methods);
    const { schema } = dereference(specification);
    if (!isRecord(schema)) {
      throw new SpecError("The spec's references can't be resolved.");
    }
    return schema;
  } catch (error) {
    throw refusalOf(error, "The spec can't be read");
  }
};
