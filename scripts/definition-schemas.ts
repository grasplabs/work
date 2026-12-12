/**
 * The published JSON Schemas of the definitions Grasp stores and exports
 * (@grasp-os/shared/definition-formats, D4): an App's definition
 * (`app.v1.json`), a workflow's (`workflow.v1.json`) and a definition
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
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { definitionSchema } from "@grasp-os/runtime/definition";
import {
  appSchemaUrl,
  packageSchemaUrl,
  workflowSchemaUrl,
} from "@grasp-os/shared/definition-formats";
import { definitionPackageSchema } from "@grasp-os/shared/definition-packages";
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
  ...z.toJSONSchema(schema, { io: "input", override }),
});

/** The package's `definition`: an App's, by its own schema's URL. */
const packagedDefinition = definitionPackageSchema.shape.app.shape.definition;

/** Each schema's file, by name, and its text. */
export const definitionSchemas = (): Record<string, string> => {
  const schemas = {
    [path.basename(appSchemaUrl)]: jsonSchemaOf(appSchemaUrl, definitionSchema),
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

const main = (): void => {
  const check = process.argv.includes("--check");
  const stale: string[] = [];
  for (const [name, text] of Object.entries(definitionSchemas())) {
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
