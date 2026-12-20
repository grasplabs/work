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

/** The kinds of entity. */
export const entityKinds = [
  "person",
  "team",
  "customer",
  "supplier",
  "project",
  "product",
  "tool",
  "routine",
  "app",
  "workflow",
  "connection",
  "term",
] as const;
export type EntityKind = (typeof entityKinds)[number];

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
}

/**
 * Every attribute a memory may be filed under, per kind of entity: the
 * fixed list. A memory about something not listed has no attribute
 * (`attribute` left out): it is kept and found, never contests another,
 * and ends only an earlier memory of its lineage it restates word for
 * word.
 */
export const entityAttributes = {
  person: {
    role: { values: "one" },
    team: { values: "many", relation: ["team"] },
    employer: { values: "one", relation: ["customer", "supplier"] },
    manager: { values: "one", relation: ["person"] },
    location: { values: "one" },
    language: { values: "many" },
    availability: { values: "one" },
    responsibility: { values: "many" },
    expertise: { values: "many" },
    owns: {
      values: "many",
      relation: [
        "customer",
        "supplier",
        "project",
        "product",
        "tool",
        "routine",
        "app",
        "workflow",
        "connection",
      ],
    },
    preference: { values: "many", ownWordOnly: true },
    instruction: { values: "many", ownWordOnly: true },
  },
  team: {
    purpose: { values: "one" },
    lead: { values: "one", relation: ["person"] },
    responsibility: { values: "many" },
    location: { values: "one" },
  },
  customer: {
    status: { values: "one" },
    renewal_date: { values: "one" },
    contract_value: { values: "one" },
    account_owner: { values: "one", relation: ["person"] },
    contact: { values: "many", relation: ["person"] },
    location: { values: "one" },
    industry: { values: "one" },
    requirement: { values: "many" },
    promise: { values: "many" },
    complaint: { values: "many" },
    next_step: { values: "many" },
  },
  supplier: {
    status: { values: "one" },
    contract_end: { values: "one" },
    terms: { values: "one" },
    account_owner: { values: "one", relation: ["person"] },
    contact: { values: "many", relation: ["person"] },
    supplies: { values: "many", relation: ["product", "tool"] },
    location: { values: "one" },
  },
  project: {
    status: { values: "one" },
    goal: { values: "one" },
    deadline: { values: "one" },
    owner: { values: "one", relation: ["person"] },
    member: { values: "many", relation: ["person", "team"] },
    customer: { values: "one", relation: ["customer"] },
    decision: { values: "many" },
    next_step: { values: "many" },
  },
  product: {
    description: { values: "one" },
    price: { values: "one" },
    status: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
    feature: { values: "many" },
  },
  tool: {
    purpose: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
    used_by: { values: "many", relation: ["person", "team"] },
    cost: { values: "one" },
  },
  routine: {
    purpose: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
    frequency: { values: "one" },
    duration: { values: "one" },
    step: { values: "many" },
    variant: { values: "many" },
    wait: { values: "many" },
    evidence: { values: "one" },
    team: { values: "many", relation: ["team"] },
    uses: { values: "many", relation: ["tool", "app", "workflow"] },
  },
  app: {
    purpose: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
    used_by: { values: "many", relation: ["person", "team"] },
  },
  workflow: {
    purpose: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
    trigger: { values: "one" },
  },
  connection: {
    purpose: { values: "one" },
    owner: { values: "one", relation: ["person", "team"] },
  },
  term: {
    definition: { values: "one" },
    synonym: { values: "many" },
  },
} as const satisfies Record<EntityKind, Record<string, AttributeRule>>;

/** Every attribute name the Brain can file a memory under. */
export type MemoryAttribute = {
  [Kind in EntityKind]: keyof (typeof entityAttributes)[Kind];
}[EntityKind];

/** The rules in declaration order, including names used by more than one kind. */
export const attributeEntries = entityKinds.flatMap((kind) =>
  Object.entries<AttributeRule>(entityAttributes[kind])
);

const attributeNames = [
  ...new Set(attributeEntries.map(([name]) => name)),
].toSorted();

/** All names once, alphabetically. Each kind keeps its own order above. */
// SAFETY: MemoryAttribute is the union of these exact keys.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const memoryAttributes = attributeNames as readonly MemoryAttribute[];

export const memoryAttributeSchema = z.enum(memoryAttributes);

/** Natural readings beyond the attribute keys, including inverse relations. */
export const attributeAliases: Partial<Record<MemoryAttribute, string>> = {
  owner:
    "owns owned responsible eigenaar bezit inhaber eigentümer gehört propietario dueño responsable propriétaire possède",
  owns: "owner owned eigenaar inhaber eigentümer propietario dueño propriétaire",
  account_owner: "owner eigenaar inhaber propietario responsable propriétaire",
  manager: "manages leidinggevende vorgesetzter jefe dirige",
  lead: "leads leiding leider leiter dirige chef",
  team: "équipe equipo ploeg",
  uses: "use used gebruikt nutzt verwendet utiliza utilise",
  used_by: "uses gebruikt nutzt utilise",
  location: "where office waar locatie standort dónde ubicación lieu",
  deadline: "due échéance plazo frist",
  role: "functie rolle rol rôle",
  contact: "contacts email phone telefoon telefon correo téléphone",
};

const personalAttributes = new Set(
  attributeEntries.flatMap(([name, rule]) => (rule.ownWordOnly ? [name] : []))
);

/** An attribute marked personal for one kind stays personal for every kind. */
export const isPersonalAttribute = (name: string | null | undefined): boolean =>
  personalAttributes.has(name ?? "");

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
