import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";

// grasp/no-shared-io as oxlint runs it, over Worker code: what it refuses
// in module scope and what it lets through.

// Its cases as Vitest's own: RuleTester takes them through its static
// `describe` and `it`.
Object.assign(RuleTester, { describe, it });

const tester = new RuleTester();

/**
 * Whether `value` is a rule as RuleTester takes it. The plugin is written
 * to oxlint's rule API, but its own types name only the parts of a node and
 * a context it reads, so they don't line up with oxlint's.
 */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["no-shared-io"];
if (!isRule(rule)) {
  throw new Error("grasp/no-shared-io isn't a rule");
}

/** A case of `code` in a Worker's module, refused for `messageId` once. */
const refused = (name: string, code: string, messageId: string) => ({
  name,
  code,
  filename: "worker.ts",
  errors: [{ messageId }],
});

/** A case of `code` in a Worker's module, let through. */
const passed = (name: string, code: string) => ({
  name,
  code,
  filename: "worker.ts",
});

tester.run("grasp/no-shared-io", rule, {
  invalid: [
    refused(
      "a set of every request's promises",
      "const underWay = new Set<Promise<void>>();",
      "ioValue"
    ),
    refused(
      "a promise kept for later",
      "let pending: Promise<string> | undefined;",
      "ioType"
    ),
    refused(
      "responses kept by URL",
      "const answers: Map<string, Response> = new Map();",
      "ioType"
    ),
    refused(
      "responses kept by URL, until there are any",
      "let answers: Map<string, Response> | undefined;",
      "ioType"
    ),
    refused(
      "promises a weak map keeps, among caches",
      "let caches: Array<WeakMap<object, Promise<string>>> = [];",
      "ioType"
    ),
    refused(
      "a stub kept",
      "let store: DurableObjectStub<Store> | undefined;",
      "ioType"
    ),
    refused(
      "an RPC stub kept",
      "let channel: Rpc.Stub<Api> | undefined;",
      "ioType"
    ),
    refused(
      "an abort controller of the module's",
      "export const stop = new AbortController();",
      "ioValue"
    ),
    refused(
      "a fetch as the module loads",
      'const page = fetch("https://example.com");',
      "ioValue"
    ),
    refused(
      "an import kept",
      'const loading = import("./module.ts");',
      "ioValue"
    ),
    refused(
      "a promise chain kept",
      "const ready = start().then(() => true);",
      "ioValue"
    ),
    refused(
      "an async function called at once",
      "const ready = (async () => await start())();",
      "ioValue"
    ),
    refused(
      "a promise put in a module variable by a request",
      'let loading;\nexport const load = () => {\n  loading ??= fetch("/data");\n  return loading;\n};',
      "ioValue"
    ),
    refused(
      "a request's promise added to a module map",
      "const inFlight = new Map();\nexport const get = (url) => {\n  inFlight.set(url, fetch(url));\n};",
      "ioValue"
    ),
  ],
  valid: [
    passed(
      "plain data by key",
      "const verified = new Map<string, { text: string; at: number }>();"
    ),
    passed(
      "functions that return promises",
      "const handlers: ReadonlyMap<string, (request: Request) => Promise<Response>> = new Map();"
    ),
    passed(
      "an async function",
      'export const load = async () => await fetch("/data");'
    ),
    passed(
      "what a weak collection keeps for a socket or a response it is given",
      "const sent = new WeakMap<WebSocket, { at: number }>();\nconst own = new WeakSet<Response>();"
    ),
    passed(
      "what a weak collection keeps for a response, until there is one",
      "let cache: WeakMap<Response, string> | undefined;\nlet seen: Readonly<{ own: WeakSet<Request> }> | null = null;"
    ),
    passed(
      "a request's promises in the request",
      'export const run = async () => {\n  const pending = fetch("/data");\n  let ready = Promise.resolve();\n  ready = pending.then(() => undefined);\n  await ready;\n};'
    ),
    passed(
      "a local variable of the module's name",
      'let cache: string | undefined;\nexport const read = async () => {\n  let cache;\n  cache = fetch("/data");\n  return await cache;\n};'
    ),
    passed(
      "an object's own promise, in its instance",
      'class Store {\n  #pending: Promise<void> | undefined;\n  run() {\n    this.#pending ??= fetch("/data").then(() => undefined);\n  }\n}'
    ),
    passed(
      "a value awaited as the module loads",
      "const config = await loadConfig();"
    ),
  ],
});
