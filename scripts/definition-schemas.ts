/**
 * The published JSON Schemas of the definitions Grasp stores and exports
 * (@grasp-os/shared/definition-formats, D4): an App's definition
 * (`app.v1.json`), a workflow's (`workflow.v1.json`), a Soul's (`soul.v1.json`) and a definition
 * package (`package.v1.json`), written from Grasp's own Zod schemas into
 * apps/schemas/public/schemas/, and committed. They describe the shape,
 * for editors and agents; rules written as refinements aren't in them,
 * and Grasp's own check stays the authority, as each says.
 *
 *   node scripts/definition-schemas.ts           write the schemas
 *   node scripts/definition-schemas.ts --check   fail when a committed one
 *                                                isn't what this writes
 *                                                (CI runs it as
 *                                                `vp run check:definition-schemas`)
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { definitionSchema } from "@grasp-os/runtime/definition";
import {
  appSchemaUrl,
  packageSchemaUrl,
  soulSchemaUrl,
  workflowSchemaUrl,
} from "@grasp-os/shared/definition-formats";
import { definitionPackageSchema } from "@grasp-os/shared/definition-packages";
import { soulDefinitionSchema } from "@grasp-os/shared/teammates";
import { workflowSchema } from "@grasp-os/workflow-schema/schema";
import { z } from "zod";

/** Where the schemas are written, from the repository's root. */
export const schemasDir = path.join(
  import.meta.dirname,
  "..",
  "apps/schemas/public/schemas"
);

/** A schema's JSON Schema, by its URL, as an input (`io: "input"`). */
const jsonSchemaOf = (
  url: string,
  schema: z.ZodType,
  override?: z.core.ToJSONSchemaParams["override"]
): Record<string, unknown> => ({
  $id: url,
  ...z.toJSONSchema(schema, {
    io: "input",
    override,
    // `keepsNoState` on non-stateful workflow steps is a `z.custom<never>()`
    // so `check.ts` receives `workflow.state_not_allowed`; represent it as
    // `{ not: {} }` in JSON Schema while failing loudly on any other custom.
    unrepresentable: ({ path: at, zodSchema, message }) => {
      if (at.at(-1) === "state" && zodSchema._zod.def.type === "custom") {
        return { not: {} };
      }
      throw new Error(message);
    },
  }),
});

/** The package's `definition`: an App's, by its own schema's URL. */
const packagedDefinition = definitionPackageSchema.shape.app.shape.definition;

/** Each schema's file, by name, and its text. */
export const definitionSchemas = (): Record<string, string> => {
  const schemas = {
    [path.basename(appSchemaUrl)]: jsonSchemaOf(appSchemaUrl, definitionSchema),
    [path.basename(soulSchemaUrl)]: jsonSchemaOf(
      soulSchemaUrl,
      soulDefinitionSchema
    ),
    [path.basename(workflowSchemaUrl)]: jsonSchemaOf(
      workflowSchemaUrl,
      workflowSchema
    ),
    [path.basename(packageSchemaUrl)]: jsonSchemaOf(
      packageSchemaUrl,
      definitionPackageSchema,
      (context) => {
        if (context.zodSchema === packagedDefinition) {
          for (const key of Object.keys(context.jsonSchema)) {
            // oxlint-disable-next-line typescript/no-dynamic-delete -- the generated schema is replaced whole
            delete context.jsonSchema[key];
          }
          context.jsonSchema.$ref = path.basename(appSchemaUrl);
        }
      }
    ),
  };
  return Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => [
      name,
      `${JSON.stringify(schema, null, 2)}\n`,
    ])
  );
};

/**
 * Inventory errors under `publicDir` (`apps/schemas/public`): `_headers` must
 * exist as a regular file, `publicDir` may contain only `_headers` and
 * `schemas`, and `publicDir/schemas` may contain only `expectedNames`.
 */
export const publicInventoryErrors = (
  publicDir: string,
  expectedNames: readonly string[]
): string[] => {
  const errors: string[] = [];
  const headersPath = path.join(publicDir, "_headers");
  let headersIsFile = false;
  try {
    headersIsFile = statSync(headersPath).isFile();
  } catch {
    // Missing: reported below.
  }
  if (!headersIsFile) {
    errors.push("Missing required file apps/schemas/public/_headers.");
  }
  const expectedPublic = new Set(["_headers", "schemas"]);
  const extraPublic = readdirSync(publicDir)
    .filter((entry) => !expectedPublic.has(entry))
    .toSorted();
  if (extraPublic.length > 0) {
    errors.push(
      `Unexpected entries in apps/schemas/public/: ${extraPublic.join(", ")}.`
    );
  }
  const expectedFiles = new Set(expectedNames);
  const extraSchemas = readdirSync(path.join(publicDir, "schemas"))
    .filter((entry) => !expectedFiles.has(entry))
    .toSorted();
  if (extraSchemas.length > 0) {
    errors.push(
      `Unexpected files in apps/schemas/public/schemas/: ${extraSchemas.join(", ")}.`
    );
  }
  return errors;
};

const main = (): void => {
  const check = process.argv.includes("--check");
  const expected = definitionSchemas();
  const stale: string[] = [];
  for (const [name, text] of Object.entries(expected)) {
    const file = path.join(schemasDir, name);
    if (!check) {
      writeFileSync(file, text);
      continue;
    }
    let committed: string | null = null;
    try {
      committed = readFileSync(file, "utf-8");
    } catch {
      // Missing: stale.
    }
    if (committed !== text) {
      stale.push(name);
    }
  }
  if (check) {
    for (const error of publicInventoryErrors(
      path.dirname(schemasDir),
      Object.keys(expected)
    )) {
      process.exitCode = 1;
      console.error(error);
    }
  }
  if (stale.length > 0) {
    process.exitCode = 1;
    console.error(
      `Stale in apps/schemas/public/schemas/: ${stale.join(", ")}. Write them again with node scripts/definition-schemas.ts and commit them.`
    );
  }
};

if (import.meta.main) {
  main();
}
