import { z } from "zod";

import { brainQuestionMaxLength } from "./brain-sources.ts";

// The part of the Brain contract that SDK code and the store have in
// common. Keep it independent of the store and the host's runtime types.

/**
 * A skill's name, as the Agent Skills format has it: lowercase letters,
 * digits and single hyphens, at most 64 characters.
 */
export const skillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/** Most characters of a question (the host's page holds to it too). */
export const questionMaxLength = brainQuestionMaxLength;

/** Most tokens a pack may be asked to fill. */
export const recallBudgetMax = 32_000;

/** Most characters of a source's identity, and of a change's key. */
export const sourceIdMaxLength = 256;

/**
 * A string as the Brain takes it: well-formed, no half of a surrogate pair
 * on its own. Every string the Brain hashes, compares or keeps as bytes is
 * one: encoding turns a lone half into U+FFFD, so two strings would become
 * one file, one key or one name, and what is read back would not be what
 * was given. Checked first, before anything encodes it; the host checks
 * with the same rule.
 */
export const wellFormedString = () =>
  z.string().refine((value) => value.isWellFormed(), {
    message: "Holds an unpaired surrogate",
    abort: true,
  });

/** A memory's id: the store's own, for citing it and retiring it. */
export const memoryIdSchema = z.uuid();
export type MemoryId = z.infer<typeof memoryIdSchema>;

/** Keys shared by the SDK, the host and the store. */
export const entityKeyPattern = /^[a-z][a-z0-9_-]{0,63}$/u;
export const entityKindSchema = wellFormedString().regex(entityKeyPattern);
export const memoryAttributeSchema = wellFormedString().regex(entityKeyPattern);
export type EntityKind = string;
export type MemoryAttribute = string;

/**
 * An attribute of a kind of entity: whether it holds one value (a newer
 * memory of the same lineage ends the one before; another lineage's
 * different value contests it) or many (each value stands beside the
 * others; a newer memory of the same lineage with the same value ends the
 * one before), and, for a relation, the kinds of entity its value is.
 */
export interface AttributeRule {
  readonly values: "one" | "many";
  readonly relation?: readonly EntityKind[];
  /** Only a person's own word may be filed under this name, even as a fact. */
  readonly ownWordOnly?: true;
  readonly aliases?: string;
}

export interface KindDefinition {
  readonly attributes?: Readonly<Record<string, AttributeRule>>;
  readonly aliases?: string;
}
export type Vocabulary = Readonly<Record<string, KindDefinition>>;

export const kindDefinitionOf = (
  vocabulary: Vocabulary,
  kind: string
): KindDefinition | undefined =>
  Object.hasOwn(vocabulary, kind) ? vocabulary[kind] : undefined;

export const attributeRuleOf = (
  vocabulary: Vocabulary,
  kind: string,
  attribute: string
): AttributeRule | undefined => {
  const rules = kindDefinitionOf(vocabulary, kind)?.attributes;
  return rules !== undefined && Object.hasOwn(rules, attribute)
    ? rules[attribute]
    : undefined;
};

/** Personal on any kind means protected on every kind. */
export const isPersonalAttribute = (
  name: string | null | undefined,
  vocabulary: Vocabulary
): boolean =>
  name !== null &&
  name !== undefined &&
  Object.values(vocabulary).some(
    ({ attributes }) =>
      attributes !== undefined &&
      Object.hasOwn(attributes, name) &&
      attributes[name]?.ownWordOnly === true
  );

/** Most names, and most identifiers, an entity of an add gives. */
export const namesPerEntityMax = 20;

/** Most characters of a memory's statement. */
export const statementMaxLength = 1000;

/** Most characters of a memory's value, and of an entity's name. */
export const valueMaxLength = 500;

/** An entity's id: the store's own, the same for every read. */
export const entityIdSchema = z.uuid();
export type EntityId = z.infer<typeof entityIdSchema>;

/**
 * An exact identifier of an entity: an email address (compared without
 * case), or a reference in some system (`ref`), written with that
 * system's name, as `crm:ACME-1` or, for the host's own records,
 * `grasp:app:<id>`, compared exactly. An identifier is evidence, never
 * access: who may read anything is the host's to say, never an email in
 * a memory.
 */
export const identifierSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("email"),
    value: wellFormedString()
      .min(3)
      .max(320)
      .regex(/^[^\s@]+@[^\s@]+$/u),
  }),
  z.strictObject({
    type: z.literal("ref"),
    value: wellFormedString()
      .min(3)
      .max(sourceIdMaxLength)
      .regex(/^\S+:\S+$/u),
  }),
]);
export type Identifier = z.infer<typeof identifierSchema>;

/** A short text a memory holds: some text, at most `max` characters. */
export const memoryText = (max: number) =>
  wellFormedString().regex(/\S/u, { message: "Holds no text" }).max(max);

export const recallQuestionSchema = wellFormedString().max(questionMaxLength);
export const recallBudgetSchema = z.strictObject({
  tokens: z.int().min(1).max(recallBudgetMax),
});
