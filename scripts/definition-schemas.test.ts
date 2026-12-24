/**
 * The definitions' published JSON Schemas (definition-schemas.ts), read
 * as an editor or an agent reads them, with a validator of their own
 * (@cfworker/json-schema): each accepts a definition of its kind and
 * refuses a shape error, and the committed files are what the generator
 * writes.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import { emptyDefinition } from "@grasp-os/runtime/definition";
import {
  appSchemaUrl,
  packageSchemaUrl,
  soulSchemaUrl,
  workflowSchemaUrl,
} from "@grasp-os/shared/definition-formats";
import { describe, expect, it } from "vite-plus/test";

import {
  definitionSchemas,
  publicInventoryErrors,
  schemasDir,
} from "./definition-schemas.ts";
import { definitionOf } from "./package-definition-fixtures.ts";

/** The committed schema of `url`. */
const committed = (url: string): Schema =>
  // SAFETY: the committed files are JSON Schemas, as the generator wrote them.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  JSON.parse(
    readFileSync(path.join(schemasDir, path.basename(url)), "utf-8")
  ) as Schema;

/**
 * Whether `instance` is valid under `url`'s schema, with the App's beside
 * it for the package's `$ref`.
 */
const valid = (url: string, instance: unknown): boolean => {
  const validator = new Validator(committed(url), "2020-12");
  if (url !== appSchemaUrl) {
    validator.addSchema(committed(appSchemaUrl));
  }
  return validator.validate(instance).valid;
};

/** A workflow/1 definition with a step. */
const workflow = {
  $schema: workflowSchemaUrl,
  bindings: { model: { contract: "grasp.model@1" } },
  steps: [{ id: "pause", type: "wait", for: "1 minute" }],
};

describe("the definitions' published JSON Schemas", () => {
  it("are committed as the generator writes them", () => {
    expect(
      Object.fromEntries(
        Object.keys(definitionSchemas()).map((name) => [
          name,
          readFileSync(path.join(schemasDir, name), "utf-8"),
        ])
      )
    ).toStrictEqual(definitionSchemas());
  });

  it("accept only a Soul's portable setup, with its own format marker", () => {
    const soul = {
      $schema: soulSchemaUrl,
      name: "Finn",
      role: "Writer",
      hue: "leaf",
      shape: "oval",
      starter: "answers",
      description: "Writes replies to customer questions.",
      playbook: "Ask for missing details.",
    };
    expect(
      [
        soul,
        { ...soul, shape: "mountain", variant: 7 },
        { ...soul, variant: -1 },
        { ...soul, $schema: appSchemaUrl },
        { ...soul, ownerId: "u" },
        { ...soul, starter: "other" },
      ].map((value) => valid(soulSchemaUrl, value))
    ).toStrictEqual([true, true, false, false, false, false]);
  });

  it("accept a definition of their kind", () => {
    expect({
      app: valid(appSchemaUrl, emptyDefinition()),
      workflow: valid(workflowSchemaUrl, workflow),
      package: valid(packageSchemaUrl, definitionOf()),
    }).toStrictEqual({ app: true, workflow: true, package: true });
  });

  it("refuse a missing required key or a value of the wrong type", () => {
    const { tables: _tables, ...noTables } = emptyDefinition();
    const { steps: _steps, ...noSteps } = workflow;
    const { unresolved: _unresolved, ...noUnresolved } = definitionOf();
    expect({
      appMissing: valid(appSchemaUrl, noTables),
      appType: valid(appSchemaUrl, { ...emptyDefinition(), tables: {} }),
      appMarker: valid(appSchemaUrl, {
        ...emptyDefinition(),
        $schema: workflowSchemaUrl,
      }),
      workflowMissing: valid(workflowSchemaUrl, noSteps),
      workflowType: valid(workflowSchemaUrl, { ...workflow, steps: "none" }),
      // Nested shapes behind `.pipe()` guards stay validated, not `{}`.
      workflowBadStep: valid(workflowSchemaUrl, {
        ...workflow,
        steps: [42],
      }),
      workflowBogusStep: valid(workflowSchemaUrl, {
        ...workflow,
        steps: [{ bogus: true }],
      }),
      workflowWaitState: valid(workflowSchemaUrl, {
        ...workflow,
        steps: [
          {
            id: "pause",
            type: "wait",
            for: "1 minute",
            state: { count: { $expr: "1" } },
          },
        ],
      }),
      workflowGenerateMissingInput: valid(workflowSchemaUrl, {
        ...workflow,
        steps: [
          {
            id: "gen",
            type: "generate",
            returns: { kind: "string" },
          },
        ],
      }),
      workflowDecideMissingInput: valid(workflowSchemaUrl, {
        ...workflow,
        steps: [
          {
            id: "ask",
            type: "decide",
            decision: "approve",
            recipients: ["role:admin"],
            prompt: "Approve?",
          },
        ],
      }),
      workflowBadParams: valid(workflowSchemaUrl, {
        ...workflow,
        params: 123,
      }),
      workflowBadState: valid(workflowSchemaUrl, {
        ...workflow,
        state: "not-an-object",
      }),
      workflowBadConnectors: valid(workflowSchemaUrl, {
        ...workflow,
        bindings: { connectors: false },
      }),
      workflowBadObjectFields: valid(workflowSchemaUrl, {
        ...workflow,
        args: { kind: "object", fields: "not-an-object" },
      }),
      appBadObjectFields: valid(appSchemaUrl, {
        ...emptyDefinition(),
        tables: [
          {
            id: "t1",
            name: "items",
            fields: [
              {
                id: "f1",
                name: "meta",
                type: { kind: "object", fields: "not-an-object" },
              },
            ],
            indexes: [],
            searchIndex: [],
          },
        ],
      }),
      packageMissing: valid(packageSchemaUrl, noUnresolved),
      packageType: valid(packageSchemaUrl, { ...definitionOf(), app: [] }),
      // The package's definition is checked as an App's.
      packageDefinition: valid(packageSchemaUrl, {
        ...definitionOf(),
        app: { ...definitionOf().app, definition: { tables: [] } },
      }),
    }).toStrictEqual({
      appMissing: false,
      appType: false,
      appMarker: false,
      workflowMissing: false,
      workflowType: false,
      workflowBadStep: false,
      workflowBogusStep: false,
      workflowWaitState: false,
      workflowGenerateMissingInput: false,
      workflowDecideMissingInput: false,
      workflowBadParams: false,
      workflowBadState: false,
      workflowBadConnectors: false,
      workflowBadObjectFields: false,
      appBadObjectFields: false,
      packageMissing: false,
      packageType: false,
      packageDefinition: false,
    });
  });

  it("checks the public asset inventory, requiring _headers as a regular file and refusing extra entries", () => {
    const expected = Object.keys(definitionSchemas());
    const root = mkdtempSync(path.join(tmpdir(), "schemas-inventory-"));
    try {
      const schemas = path.join(root, "schemas");
      mkdirSync(schemas);
      for (const name of expected) {
        writeFileSync(path.join(schemas, name), "{}\n");
      }
      const missingHeaders = publicInventoryErrors(root, expected);

      mkdirSync(path.join(root, "_headers"));
      const headersIsDir = publicInventoryErrors(root, expected);
      rmSync(path.join(root, "_headers"), { recursive: true });

      writeFileSync(path.join(root, "_headers"), "/schemas/*\n");
      const clean = publicInventoryErrors(root, expected);

      writeFileSync(path.join(root, "_redirects"), "/* /x 200\n");
      writeFileSync(path.join(schemas, "extra.json"), "{}\n");
      const extras = publicInventoryErrors(root, expected);

      expect({
        committed: publicInventoryErrors(path.dirname(schemasDir), expected),
        missingHeaders,
        headersIsDir,
        clean,
        extras,
      }).toStrictEqual({
        committed: [],
        missingHeaders: ["Missing required file apps/schemas/public/_headers."],
        headersIsDir: ["Missing required file apps/schemas/public/_headers."],
        clean: [],
        extras: [
          "Unexpected entries in apps/schemas/public/: _redirects.",
          "Unexpected files in apps/schemas/public/schemas/: extra.json.",
        ],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
