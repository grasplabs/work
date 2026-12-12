/**
 * The definitions' published JSON Schemas (definition-schemas.ts), read
 * as an editor or an agent reads them, with a validator of their own
 * (@cfworker/json-schema): each accepts a definition of its kind and
 * refuses a shape error, and the committed files are what the generator
 * writes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { Validator } from "@cfworker/json-schema";
import type { Schema } from "@cfworker/json-schema";
import { emptyDefinition } from "@grasp-os/runtime/definition";
import {
  appSchemaUrl,
  packageSchemaUrl,
  workflowSchemaUrl,
} from "@grasp-os/shared/definition-formats";
import { describe, expect, it } from "vite-plus/test";

import { definitionSchemas, schemasDir } from "./definition-schemas.ts";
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
      packageMissing: false,
      packageType: false,
      packageDefinition: false,
    });
  });
});
