import {
  entityAttributes,
  entityIdSchema,
  entityKinds,
  identifierSchema,
  memoryIdSchema,
  namesPerEntityMax,
  recallQuestionSchema,
  recallBudgetSchema,
  statementMaxLength,
  valueMaxLength,
  memoryText,
} from "@grasp-os/shared/brain-code";
import type { AttributeRule } from "@grasp-os/shared/brain-code";
import { skillNameSchema } from "@grasp-os/shared/skills";
import { z } from "zod";

import {
  defineBrainCatalog,
  brainProducers,
  brainFoundValues,
} from "./brain-operations.ts";

export * from "./brain-operations.ts";
export type { BrainInput, BrainOutput } from "./brain-recall.ts";

// Only the host resolves the catalog's schemas. The SDK imports the
// resulting types alone. Code never supplies a reader, a writer, groups,
// a vector or the evidence Core keeps with a result.
const asOf = z.iso.datetime({ offset: true }).optional();
const after = z.string().optional();
const next = z.string().nullable();
const skillVersion = {
  scope: z.enum(["grasp", "company"]),
  name: skillNameSchema,
  version: z.int().positive(),
};
const kind = z.enum(entityKinds);
export const brainRelationSideSchema = z.enum(["about", "object"]);
const entity = z.strictObject({
  id: entityIdSchema,
  kind,
  name: z.string().nullable(),
});
const memory = z.strictObject({
  id: memoryIdSchema,
  attribute: z.string().nullable(),
  value: z.string().nullable(),
  statement: z.string(),
  learnedAt: z.iso.datetime(),
  confirmed: z.boolean(),
  contested: z.boolean(),
});
export { memoryText } from "@grasp-os/shared/brain-code";
export const memoryAboutSchema = z.strictObject({
  kind,
  id: entityIdSchema.optional(),
  names: z.array(memoryText(valueMaxLength)).max(namesPerEntityMax).default([]),
  identifiers: z.array(identifierSchema).max(namesPerEntityMax).default([]),
});

// Attributes with a text value, as opposed to a relation to another
// entity. The App's facts exclude a person's own words.
export const valueRules = Object.values(entityAttributes).flatMap((rules) =>
  Object.entries(rules).flatMap(([name, rule]: [string, AttributeRule]) =>
    rule.relation === undefined ? [{ name, many: rule.values === "many" }] : []
  )
);
const factAttributes = valueRules
  .map(({ name }) => name)
  .filter((name) => name !== "preference" && name !== "instruction");

const inputs = {
  recall: z.strictObject({
    question: recallQuestionSchema,
    budget: recallBudgetSchema,
    asOf,
  }),
  task: z.strictObject({
    task: recallQuestionSchema.trim().min(1),
  }),
  // A selected skill can be passed intact. Strip its description and
  // any other fields before resolving the reference.
  skill: z.strictObject({
    skill: z.object(skillVersion),
  }),
  entity: z.strictObject({ entity: entityIdSchema, asOf, after }),
  find: z
    .strictObject({
      kind: kind.optional(),
      name: memoryText(valueMaxLength).optional(),
      identifier: identifierSchema.optional(),
      after,
    })
    .refine(
      (request) =>
        request.kind !== undefined ||
        request.name !== undefined ||
        request.identifier !== undefined
    ),
  fact: z.strictObject({
    about: memoryAboutSchema,
    attribute: z.enum([...new Set(factAttributes)]).optional(),
    value: memoryText(valueMaxLength).optional(),
    statement: memoryText(statementMaxLength),
  }),
  memory: z.strictObject({ memory: memoryIdSchema }),
};

const outputs = {
  pack: z.strictObject({
    items: z.array(
      z.strictObject({
        source: z.strictObject({
          producer: z.enum(brainProducers),
          id: z.string().min(1),
        }),
        version: z.int().positive(),
        position: z.int().nonnegative(),
        text: z.string(),
        whole: z.boolean(),
        found: z.enum(brainFoundValues),
      })
    ),
    notFound: z.array(z.string()),
    truncated: z.boolean(),
  }),
  selection: z.strictObject({
    skills: z.array(
      z.strictObject({ ...skillVersion, description: z.string() })
    ),
  }),
  skillText: z.strictObject({ ...skillVersion, text: z.string() }),
  card: z
    .strictObject({
      entity,
      attributes: z.array(
        z.strictObject({
          attribute: z.string(),
          memories: z.array(memory),
          contested: z.boolean(),
        })
      ),
      relations: z.array(
        z.strictObject({
          attribute: z.string().nullable(),
          side: brainRelationSideSchema,
          other: entity,
          memory,
        })
      ),
      notes: z.array(memory),
      next,
    })
    .nullable(),
  entities: z.strictObject({ entities: z.array(entity), next }),
  remembered: z.strictObject({
    memory: memoryIdSchema,
    entity: entityIdSchema,
  }),
  forgotten: z.boolean(),
};

export const brainCatalog = defineBrainCatalog<typeof inputs, typeof outputs>(
  (input, output) => ({ input: inputs[input], output: outputs[output] })
);

// Infer plain request and result shapes here, so the compiler emits SDK
// declarations that need neither Zod nor the host's schema definitions.
// Each signature is a narrower view of the same parser.
type Signatures<Inputs, Outputs> = {
  [Name in keyof Inputs]: {
    input: { parse: (value: Inputs[Name]) => unknown };
  };
} & {
  [Name in keyof Outputs]: {
    output: { parse: (value: unknown) => Outputs[Name] };
  };
};
const signaturesOf = <Inputs, Outputs>(
  catalog: {
    [Name in keyof Inputs]: { input: z.ZodType<unknown, Inputs[Name]> };
  } & {
    [Name in keyof Outputs]: { output: z.ZodType<Outputs[Name]> };
  }
): Signatures<Inputs, Outputs> => catalog;

const signatures = signaturesOf(brainCatalog);
export type BrainSignatures = typeof signatures;
