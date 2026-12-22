import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { jsonSchemaOf, ruledDeclaration } from "@grasp-os/runtime/connector";
import type { HttpMethod } from "@grasp-os/runtime/connector/names";
import type { ToolReach } from "@grasp-os/shared/connect";

import { readSpec } from "./openapi.ts";
import type { Spec, SpecAuth, SpecOperation, SpecReading } from "./openapi.ts";

// The OpenAPI generator's writing (GRA-2319): a spec's tools as ordinary
// `@grasp-os/sdk/connector` source, one `tool` per operation, in a file of
// their own that regeneration replaces. Every name and string the spec
// gives reaches the source as a JSON literal or a key checked as a plain
// identifier, never as code, and the file's comments are its own.

const json = (value: unknown): string => JSON.stringify(value);

const identifier = /^[A-Za-z_$][\w$]*$/u;

/** A property's key in an object literal: a JSON string unless plain. */
const keyOf = (name: string): string =>
  identifier.test(name) ? name : json(name);

/** Reads a property: `.name`, or `?.name` where it may be missing. */
const read = (name: string, maybe: boolean): string => {
  if (identifier.test(name)) {
    return `${maybe ? "?." : "."}${name}`;
  }
  return `${maybe ? "?." : ""}[${json(name)}]`;
};

/** A scalar's builder call, or undefined for a kind that holds values. */
const scalarOf = (descriptor: ValueDescriptor): string | undefined => {
  if (descriptor.kind === "string") {
    const format = (
      ["email", "datetime", "date", "url", "segment"] as const
    ).find((name) => descriptor[name] === true);
    return format === undefined ? "v.string()" : `v.string().${format}()`;
  }
  if (descriptor.kind === "number") {
    const bounds = [
      ...(descriptor.min === undefined ? [] : [`.min(${descriptor.min})`]),
      ...(descriptor.max === undefined ? [] : [`.max(${descriptor.max})`]),
    ].join("");
    return `v.number()${descriptor.integer ? ".integer()" : ""}${bounds}`;
  }
  if (
    descriptor.kind === "boolean" ||
    descriptor.kind === "null" ||
    descriptor.kind === "json"
  ) {
    return `v.${descriptor.kind}()`;
  }
  if (descriptor.kind === "literal") {
    return `v.literal(${json(descriptor.value)})`;
  }
  return descriptor.kind === "enum"
    ? `v.enum(${json(descriptor.values)})`
    : undefined;
};

/**
 * Writes descriptors as builder calls. A descriptor in `named` is written
 * as its name instead: a page's item, which the answer holds and the
 * tool's `returns` names too.
 */
const writer = (named: ReadonlyMap<ValueDescriptor, string>) => {
  const builderOf = (descriptor: ValueDescriptor, indent: string): string => {
    const scalar = scalarOf(descriptor);
    if (scalar !== undefined) {
      return scalar;
    }
    // oxlint-disable no-use-before-define -- what a value holds are values
    if (descriptor.kind === "array") {
      return `v.array(${valueOf(descriptor.item, indent)})`;
    }
    if (descriptor.kind === "record") {
      return `v.record(${valueOf(descriptor.value, indent)})`;
    }
    if (descriptor.kind === "union") {
      const members = descriptor.members.map((member) =>
        valueOf(member, indent)
      );
      return `v.union(${members.join(", ")})`;
    }
    if (descriptor.kind === "object") {
      return `v.object(${shapeOf(descriptor.fields, indent)})`;
    }
    // oxlint-enable no-use-before-define
    throw new Error(`A spec makes no ${descriptor.kind}.`);
  };
  const valueOf = (descriptor: ValueDescriptor, indent: string): string => {
    const name = named.get(descriptor);
    if (name !== undefined) {
      return name;
    }
    const nullable = descriptor.nullable ? ".nullable()" : "";
    const optional = descriptor.presence === "optional" ? ".optional()" : "";
    return `${builderOf(descriptor, indent)}${nullable}${optional}`;
  };
  const shapeOf = (
    fields: Readonly<Record<string, ValueDescriptor>>,
    indent: string
  ): string => {
    const entries = Object.entries(fields);
    if (entries.length === 0) {
      return "{}";
    }
    const inner = `${indent}  `;
    const lines = entries.map(
      ([name, field]) => `${inner}${keyOf(name)}: ${valueOf(field, inner)},`
    );
    return `{\n${lines.join("\n")}\n${indent}}`;
  };
  return { valueOf, shapeOf };
};

const plain = writer(new Map());

/** Whether a list's next page is asked for with a number. */
const numbered = (page: NonNullable<SpecOperation["page"]>): boolean =>
  page.counted?.number === true || page.offset !== undefined;

/**
 * The request a handler sends: its path, query and body, from its args,
 * each as the caller gave it but those `given` writes otherwise.
 */
const requestOf = (
  operation: SpecOperation,
  returns: string,
  given: ReadonlyMap<string, string> = new Map()
): string => {
  const argument = (name: string, separator?: string): string => {
    const value = given.get(name) ?? `args${read(name, false)}`;
    const sent =
      separator === undefined ? value : `${value}?.join(${json(separator)})`;
    return `${keyOf(name)}: ${sent}`;
  };
  const path = operation.parameters.filter(
    (parameter) => parameter.in === "path"
  );
  const query = operation.parameters.filter(
    (parameter) => parameter.in === "query"
  );
  const parts = [
    ["path", path.map((parameter) => argument(parameter.name))],
    [
      "query",
      query.map((parameter) => argument(parameter.name, parameter.separator)),
    ],
    ["body", operation.body.map((name) => argument(name))],
  ] as const;
  const init = [
    ...parts
      .filter(([, members]) => members.length > 0)
      .map(([part, members]) => `${part}: { ${members.join(", ")} }`),
    ...(operation.answer === undefined ? [] : [`returns: ${returns}`]),
  ];
  const options = init.length === 0 ? "" : `, { ${init.join(", ")} }`;
  return `api.${operation.method.toLowerCase()}(${json(operation.path)}${options})`;
};

/**
 * Whether an answer surely holds its list at `items`: the answer itself,
 * or a field each step requires and none may be null, as a list read by
 * `--list` always is. Elsewhere the handler reads a list left out as none.
 */
const holdsList = (
  answer: ValueDescriptor | undefined,
  items: readonly string[]
): boolean => {
  let at = answer;
  for (const name of items) {
    if (at?.kind !== "object" || at.nullable) {
      return false;
    }
    at = Object.hasOwn(at.fields, name) ? at.fields[name] : undefined;
    if (at?.presence !== "required") {
      return false;
    }
  }
  return at !== undefined && !at.nullable;
};

/** The list at `items` in an answer, or none where it may be left out. */
const listIn = (operation: SpecOperation, items: readonly string[]): string => {
  const at = `answer${items.map((name) => read(name, false)).join("")}`;
  return holdsList(operation.answer, items) ? at : `${at} ?? []`;
};

const handlerOf = (operation: SpecOperation, indent: string): string => {
  const takes =
    operation.parameters.length + operation.body.length > 0 ? "args" : "_args";
  const { page } = operation;
  if (page?.offset !== undefined) {
    // Always asks for a number of items, so a page that holds fewer, or
    // more, than it asked for is the last it reads. It always sends the
    // offset too, 0 for the first page: an API that requires it refuses a
    // first page without it, and to one that doesn't, 0 is what leaving it
    // out means.
    const { offset, limit, most } = page.offset;
    const from = `args${read(offset, false)} ?? 0`;
    const asked = `args${read(limit, false)} ?? ${most}`;
    const given = new Map([
      [offset, from],
      [limit, asked],
    ]);
    return [
      `async ({ api }, args) => {`,
      `${indent}  const answer = await ${requestOf(operation, "schema", given)};`,
      `${indent}  const listed = ${listIn(operation, page.items)};`,
      `${indent}  return { items: listed, next: offsetAfter(${from}, ${asked}, listed.length) };`,
      `${indent}}`,
    ].join("\n");
  }
  const call = requestOf(operation, "schema");
  if (page !== undefined) {
    const listed = listIn(operation, page.items);
    let next = "null";
    if (page.next !== undefined) {
      next = `answer${page.next.map((name, index) => read(name, index > 0)).join("")} ?? null`;
    } else if (page.counted !== undefined) {
      // The last page is the one that holds nothing: how many items a full
      // one holds is the vendor's to change, so a short one says nothing.
      const after = `pageAfter(args${read(page.counted.name, false)})`;
      const count = holdsList(operation.answer, page.items)
        ? `${listed}.length`
        : `(${listed}).length`;
      next = `${count} === 0 ? null : ${page.counted.number ? after : `${after}?.toString() ?? null`}`;
    }
    return [
      `async ({ api }, ${takes}) => {`,
      `${indent}  const answer = await ${call};`,
      `${indent}  return { items: ${listed}, next: ${next} };`,
      `${indent}}`,
    ].join("\n");
  }
  if (operation.answer === undefined) {
    return [
      `async ({ api }, ${takes}) => {`,
      `${indent}  await ${call};`,
      `${indent}  return {};`,
      `${indent}}`,
    ].join("\n");
  }
  return operation.wrapped
    ? `async ({ api }, ${takes}) => ({ answer: await ${call} })`
    : `async ({ api }, ${takes}) => await ${call}`;
};

/** Preserve the original handler whenever the vendor needs a transform
 * or a different wire validator. Generated tools stay lazy in either case. */
const directGet = (operation: SpecOperation): string | undefined => {
  const { args, parameters } = operation;
  if (
    operation.method !== "GET" ||
    operation.answer === undefined ||
    operation.wrapped ||
    operation.page !== undefined ||
    operation.body.length > 0 ||
    args.kind !== "object"
  ) {
    return undefined;
  }
  const query: string[] = [];
  for (const parameter of parameters) {
    const field = args.fields[parameter.name];
    if (!field || parameter.separator !== undefined) {
      return undefined;
    }
    if (parameter.in === "path") {
      if (
        field.nullable ||
        field.presence !== "required" ||
        (field.kind !== "string" && field.kind !== "number")
      ) {
        return undefined;
      }
    } else {
      if (
        field.kind !== "string" &&
        field.kind !== "number" &&
        field.kind !== "boolean"
      ) {
        return undefined;
      }
      query.push(parameter.name);
    }
  }
  return `http.get(${json(operation.path)}${query.length === 0 ? "" : `, { query: ${json(query)} }`})`;
};

const toolOf = (operation: SpecOperation, reach: ToolReach, base: string) => {
  const indent = "      ";
  const declared = ruledDeclaration(
    operation.name,
    jsonSchemaOf(operation.args),
    { readOnly: operation.readOnly, reach },
    [{ method: operation.method, path: `${base}${operation.path}` }]
  );
  const name = json(operation.name);
  let returns = "schema";
  if (operation.page !== undefined) {
    returns = `${numbered(operation.page) ? "countedPage" : "page"}(items[${name}])`;
  } else if (operation.answer === undefined) {
    returns = "v.object({})";
  } else if (operation.wrapped) {
    returns = "v.object({ answer: schema })";
  }
  const args = operation.args.kind === "object" ? operation.args.fields : {};
  const direct = declared.readOnly ? directGet(operation) : undefined;
  const route = `${operation.method} ${operation.path}`;
  const source = [
    `  get ${name}() {`,
    // The answer's schema, built once for the tool and its handler.
    ...(operation.answer === undefined
      ? []
      : [`    const schema = answers[${name}];`]),
    `    return tool({`,
    `${indent}description: ${json(operation.description)},`,
    `${indent}readOnly: ${String(declared.readOnly)},`,
    `${indent}reach: ${json(declared.reach)},`,
    ...(operation.scopes.length === 0
      ? []
      : [`${indent}scopes: ${json(operation.scopes)},`]),
    ...(direct === undefined ? [`${indent}routes: [${json(route)}],`] : []),
    `${indent}args: ${plain.shapeOf(args, indent)},`,
    `${indent}returns: ${returns},`,
    `${indent}handler: ${direct ?? handlerOf(operation, indent)},`,
    "    });",
    "  },",
  ].join("\n");
  return { source, usesHttp: direct !== undefined };
};

/** What the SDK's `auth` takes for the spec's sign-in, but the account. */
const signInOf = (auth: SpecAuth): object => {
  if (auth.kind === "oauth2") {
    const { authorizeUrl, tokenUrl, scopes } = auth;
    return { authorizeUrl, tokenUrl, scopes };
  }
  const { header, prefix } = auth;
  return prefix === undefined ? { header } : { header, prefix };
};

/**
 * How a connector's tools are made from its spec: what it is read with
 * (`SpecReading`, which the generated file records), and which tools.
 */
export interface GenerateOptions extends SpecReading {
  /** The methods tools are made of: every one a connector may call, unless said. */
  readonly methods?: readonly HttpMethod[];
  /**
   * Whom its tools reach, which no spec says: `others` unless the
   * connector says less, so a tool is never classed below what it may do.
   * A tool the class rules find reaching others reaches others whatever
   * this says, and one named for a change is no read.
   */
  readonly reach?: ToolReach;
}

/**
 * What a generated file says of the offset after a page, where lists are
 * read by offset: none after a page that holds fewer items than it asked
 * for, the last, or more, which the API didn't page as asked; nor past the
 * numbers it can count. It only grows, so no page is asked for twice; an
 * API that ignores the offset and answers full pages has a walk that
 * doesn't end on its own, as a list counted by pages has.
 */
const offsetAfter = [
  "/** The offset after `count` items from `offset`, `limit` asked for; none after a page that wasn't full or held more. */",
  "const offsetAfter = (offset: number, limit: number, count: number): number | null => {",
  "  const at = offset + count;",
  "  return count === limit && Number.isSafeInteger(at) ? at : null;",
  "};",
  "",
];

/** What a generated file says of the page after one, where lists count theirs. */
const pageAfter = [
  "/** The page after `page`, counted from 1, the first unless given; none after what isn't a page. */",
  "const pageAfter = (page: unknown): number | null => {",
  '  const given = String(page ?? "") || "1";',
  "  const at = Number(given);",
  "  return /^[1-9][0-9]*$/u.test(given) && at < Number.MAX_SAFE_INTEGER ? at + 1 : null;",
  "};",
  "",
];

/** A spec's tools as source; `url` is the address it was read from. */
const sourceOf = (
  spec: Spec,
  url: string,
  {
    scheme,
    server,
    list,
    reach,
  }: GenerateOptions & { readonly reach: ToolReach }
): string => {
  const pages = spec.operations.flatMap((operation) =>
    operation.page === undefined ? [] : [{ operation, page: operation.page }]
  );
  const withItems = writer(
    new Map(
      pages.map(({ operation, page }) => [
        page.item,
        `items[${json(operation.name)}]`,
      ])
    )
  );
  const counted = pages.filter(({ page }) => numbered(page));
  const tools = spec.operations.map((operation) =>
    toolOf(operation, reach, spec.base)
  );
  const imports = [
    ...(counted.length > 0 ? ["countedPage"] : []),
    ...(tools.some(({ usesHttp }) => usesHttp) ? ["http"] : []),
    ...(pages.length > counted.length ? ["page"] : []),
    "tool",
    "v",
  ];
  const recorded = [
    `url: ${json(url)}`,
    `sha256: ${json(spec.sha256)}`,
    ...Object.entries({ scheme, server, list }).flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}: ${json(value)}`]
    ),
  ];
  const openapi = `{ ${recorded.join(", ")} }`;
  // Each a getter, so a connector's isolate, which serves one call, builds
  // only the schemas and tool that call reads (the runtime's define.ts,
  // `serveDeclared`).
  const entries = (
    getters: readonly { name: string; value: string }[]
  ): string[] =>
    getters.map(
      ({ name, value }) => `  get ${json(name)}() {\n    return ${value};\n  },`
    );
  return [
    "// Generated by @grasp-os/compiler from the OpenAPI spec at `openapi.url`,",
    "// whose text hashes to `openapi.sha256`. Regeneration replaces this file:",
    "// change the connector in a file of its own.",
    "",
    `import { ${imports.join(", ")} } from "@grasp-os/sdk/connector";`,
    "",
    `export const openapi = ${openapi} as const;`,
    "",
    `export const hosts = [${json(spec.host)}];`,
    "",
    `export const base = ${json(spec.base)};`,
    "",
    ...(spec.auth === undefined
      ? []
      : [`export const signIn = ${json(signInOf(spec.auth))} as const;`, ""]),
    ...(pages.some(({ page }) => page.counted !== undefined) ? pageAfter : []),
    ...(pages.some(({ page }) => page.offset !== undefined) ? offsetAfter : []),
    "const items = {",
    ...entries(
      pages.map(({ operation, page }) => ({
        name: operation.name,
        value: plain.valueOf(page.item, "    "),
      }))
    ),
    "};",
    "",
    "const answers = {",
    ...entries(
      spec.operations.flatMap(({ name, answer }) =>
        answer === undefined
          ? []
          : [{ name, value: withItems.valueOf(answer, "    ") }]
      )
    ),
    "};",
    "",
    "export const tools = {",
    ...tools.map(({ source }) => source),
    "};",
    "",
  ].join("\n");
};

/**
 * Generates a connector's tools from its vendor's spec: the source of the
 * file regeneration replaces, and the spec as read, with what it skipped.
 * It exports the spec's URL and hash (`openapi`), the host, base path and
 * sign-in the spec names (`hosts`, `base`, `signIn`) and the tools; the
 * connector's own file adds the rest.
 */
export const generateConnector = async (
  input: string,
  url: string,
  { reach = "others", ...options }: GenerateOptions = {}
): Promise<{ source: string; spec: Spec }> => {
  const { methods } = options;
  const spec = await readSpec(input, url, options, { methods, reach });
  return { source: sourceOf(spec, url, { ...options, reach }), spec };
};
