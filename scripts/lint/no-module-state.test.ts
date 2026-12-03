import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";

// grasp/no-module-state as oxlint runs it, over connector code: what it
// refuses in module scope and what it lets through.

// Its cases as Vitest's own: RuleTester takes them through its static
// `describe` and `it`.
Object.assign(RuleTester, { describe, it });

const tester = new RuleTester();

/** Whether `value` is a rule as RuleTester takes it (no-shared-io.test.ts). */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["no-module-state"];
if (!isRule(rule)) {
  throw new Error("grasp/no-module-state isn't a rule");
}

/** A case of `code` in a connector's module, refused for `messageId` once. */
const refused = (name: string, code: string, messageId: string) => ({
  name,
  code,
  filename: "connector.ts",
  errors: [{ messageId }],
});

/** A case of `code` in a connector's module, let through. */
const passed = (name: string, code: string) => ({
  name,
  code,
  filename: "connector.ts",
});

tester.run("grasp/no-module-state", rule, {
  invalid: [
    refused(
      "a module `let`",
      "let lastPage: string | undefined;",
      "changingBinding"
    ),
    refused("a module `var`", "var calls = 0;", "changingBinding"),
    refused(
      "an exported module `let`",
      "export let token = '';",
      "changingBinding"
    ),
    {
      ...refused(
        "a module binding assigned by a call",
        "let seen: string;\nexport const read = (page: string) => {\n  seen = page;\n};",
        "changingBinding"
      ),
      errors: [{ messageId: "changingBinding" }, { messageId: "moduleWrite" }],
    },
    refused(
      "a member of a module object written by a call",
      "const state = { page: '' };\nexport const read = (page: string) => {\n  state.page = page;\n};",
      "moduleWrite"
    ),
    refused(
      "an index of a module object written by a call",
      "const pages: Record<string, string> = {};\nexport const read = (id: string, page: string) => {\n  pages[id] = page;\n};",
      "moduleWrite"
    ),
    refused(
      "a member of a module object deleted by a call",
      "const pages: Record<string, string> = {};\nexport const forget = (id: string) => {\n  delete pages[id];\n};",
      "moduleWrite"
    ),
    refused(
      "a module counter counted by a call",
      "const counts = { calls: 0 };\nexport const read = () => {\n  counts.calls++;\n};",
      "moduleWrite"
    ),
    refused(
      "a module map filled by a call",
      "const pages = new Map<string, string>();\nexport const read = (id: string, page: string) => {\n  pages.set(id, page);\n};",
      "moduleWrite"
    ),
    refused(
      "a module set filled by a nested callback",
      "const seen = new Set<string>();\nexport const read = (ids: string[]) => {\n  ids.forEach((id) => seen.add(id));\n};",
      "moduleWrite"
    ),
    refused(
      "a module array pushed to by a method",
      "const pages: string[] = [];\nexport const api = {\n  read(page: string) {\n    pages.push(page);\n  },\n};",
      "moduleWrite"
    ),
    refused(
      "a nested member of a module object written by a call",
      "const cache = { byAccount: new Map() };\nexport const read = (id: string) => {\n  cache.byAccount.set(id, 1);\n};",
      "moduleWrite"
    ),
    refused(
      "an imported binding's member written by a call",
      "import { registry } from './registry.ts';\nexport const read = (id: string) => {\n  registry.last = id;\n};",
      "moduleWrite"
    ),
    refused(
      "a global written by a call",
      "export const read = (page: string) => {\n  globalThis.lastPage = page;\n};",
      "globalWrite"
    ),
    refused(
      "a global written as the module loads",
      "globalThis.ready = true;",
      "globalWrite"
    ),
  ],
  valid: [
    passed(
      "constant tables",
      "const verbs: ReadonlySet<string> = new Set(['get', 'list']);\nconst kinds = { mail: 'message' };"
    ),
    passed(
      "a table filled as the module loads",
      "const byName = new Map<string, number>();\nfor (const [index, name] of ['a', 'b'].entries()) {\n  byName.set(name, index);\n}"
    ),
    passed(
      "a call's own state",
      "export const read = (ids: string[]) => {\n  const seen = new Set<string>();\n  let last = '';\n  for (const id of ids) {\n    seen.add(id);\n    last = id;\n  }\n  return [seen, last];\n};"
    ),
    passed(
      "a local binding of a module binding's name",
      "const pages = new Map<string, string>();\nexport const read = (id: string) => {\n  const pages = new Map<string, string>();\n  pages.set(id, id);\n  return pages;\n};"
    ),
    passed(
      "a module constant read by a call",
      "const verbs = new Set(['get']);\nexport const isRead = (verb: string) => verbs.has(verb);"
    ),
    passed(
      "an object a call made, written by it",
      "export const read = (page: string) => {\n  const state = { page: '' };\n  state.page = page;\n  return state;\n};"
    ),
  ],
});
