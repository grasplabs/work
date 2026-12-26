import { checkWorkflow } from "@grasp-os/workflow-schema/check";

/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { documentOf } from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";

// What the tests of the canvas's edits share: a workflow, its steps, and what
// an edited one holds.

export const workflow = {
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
  args: { kind: "object", fields: {} },
  returns: { kind: "string" },
  result: { $expr: "summary.text" },
  bindings: {
    model: { contract: "model@1" },
    connectors: {
      crm: { contract: "crm.records@1", title: "Records" },
      mail: { contract: "mail.send@1" },
    },
    decisions: { approve: { contract: "decision@1" } },
    apps: {
      notes: {
        app: "app_1",
        functions: { fn_1: "notes.create" },
        title: "Notes",
      },
    },
  },
  steps: [
    {
      id: "lookup",
      type: "call",
      connection: "crm",
      action: "contacts.find",
      args: { email: { $expr: "args.email" } },
    },
    {
      id: "check",
      type: "if",
      condition: { $expr: "lookup.found" },
      then: [
        {
          id: "summary",
          type: "generate",
          instructions: "Summarise",
          input: { $expr: "lookup" },
          returns: { kind: "string" },
        },
      ],
    },
    {
      id: "guarded",
      type: "try",
      try: [{ id: "notify", type: "wait", for: "1 hour" }],
      catch: { code: "x" },
    },
  ],
};

export const source = JSON.stringify(workflow, null, 2);

/** What `keys` lead to in `text`'s workflow, if anything. */
export const at = (text: string, ...keys: (string | number)[]): unknown => {
  let value: unknown = documentOf(text);
  for (const key of keys) {
    value =
      typeof value === "object" && value !== null
        ? Object.entries(value).find(([name]) => name === String(key))?.[1]
        : undefined;
  }
  return value;
};

/** The IDs of the steps in the list `keys` lead to in `text`'s workflow. */
export const idsAt = (
  text: string,
  ...keys: (string | number)[]
): unknown[] => {
  const list = at(text, ...keys);
  return Array.isArray(list)
    ? list.map((_step: unknown, index) => at(text, ...keys, index, "id"))
    : [];
};

/** A branch step whose condition is `expression`. */
export const branch = (id: string, expression: string) => ({
  id,
  type: "if",
  condition: { $expr: expression },
  then: [],
});

/** A wait, with whatever `more` holds. */
export const waitAs = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "wait",
  for: "1 day",
  ...more,
});

/** What core's own check says of `text`: nothing where it passes. */
export const problems = (text: string) => {
  const checked = checkWorkflow(documentOf(text));
  return checked.ok ? [] : checked.problems;
};

// Who reads a step comes from the format's parser, loaded once.
await loadExpressionParser();
