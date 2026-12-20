import { isPersonalAttribute as personalIn } from "./brain-contract.ts";
import type {
  AttributeRule,
  Identifier,
  Vocabulary,
} from "./brain-contract.ts";

export {
  skillNameSchema,
  questionMaxLength,
  recallBudgetMax,
  sourceIdMaxLength,
  wellFormedString,
  memoryIdSchema,
  type MemoryId,
  entityKeyPattern,
  entityKindSchema,
  memoryAttributeSchema,
  type EntityKind,
  type MemoryAttribute,
  type AttributeRule,
  attributeRuleOf,
  type KindDefinition,
  type Vocabulary,
  namesPerEntityMax,
  statementMaxLength,
  valueMaxLength,
  entityIdSchema,
  type EntityId,
  identifierSchema,
  type Identifier,
  memoryText,
  recallQuestionSchema,
  recallBudgetSchema,
} from "./brain-contract.ts";

export const isPersonalIdentifier = ({ type, value }: Identifier): boolean =>
  type === "email" || value.startsWith("grasp:person:");

const team = {
  aliases: "équipe equipo ploeg",
  values: "many",
  relation: ["team"],
} as const;
const location = {
  aliases: "where office waar locatie standort dónde ubicación lieu",
  values: "one",
} as const;
const accountOwner = {
  aliases: "owner eigenaar inhaber propietario responsable propriétaire",
  values: "one",
  relation: ["person"],
} as const;
const contact = {
  aliases: "contacts email phone telefoon telefon correo téléphone",
  values: "many",
  relation: ["person"],
} as const;
const usedBy = {
  aliases: "uses gebruikt nutzt utilise",
  values: "many",
  relation: ["person", "team"],
} as const;
const owner = {
  aliases:
    "owns owned responsible eigenaar bezit inhaber eigentümer gehört propietario dueño responsable propriétaire possède",
  values: "one",
  relation: ["person", "team"],
} as const;

/** Starter definitions. Undeclared fields accept multiple text values. */
export const graspVocabulary = {
  person: {
    aliases: "people persoon mensen Personen personne persona",
    attributes: {
      role: { aliases: "functie rolle rol rôle", values: "one" },
      team,
      employer: { values: "one", relation: ["customer", "supplier"] },
      manager: {
        aliases: "manages leidinggevende vorgesetzter jefe dirige",
        values: "one",
        relation: ["person"],
      },
      location,
      language: { values: "many" },
      availability: { values: "one" },
      responsibility: { values: "many" },
      expertise: { values: "many" },
      owns: {
        aliases:
          "owner owned eigenaar inhaber eigentümer propietario dueño propriétaire",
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
  },
  team: {
    aliases: "ploeg équipe equipo",
    attributes: {
      purpose: { values: "one" },
      lead: {
        aliases: "leads leiding leider leiter dirige chef",
        values: "one",
        relation: ["person"],
      },
      responsibility: { values: "many" },
      location,
    },
  },
  customer: {
    aliases: "client klant klanten Kunde Kunden cliente",
    attributes: {
      status: { values: "one" },
      renewal_date: { values: "one" },
      contract_value: { values: "one" },
      account_owner: accountOwner,
      contact,
      location,
      industry: { values: "one" },
      requirement: { values: "many" },
      promise: { values: "many" },
      complaint: { values: "many" },
      next_step: { values: "many" },
    },
  },
  supplier: {
    aliases: "vendor leverancier Lieferant Lieferanten fournisseur proveedor",
    attributes: {
      status: { values: "one" },
      contract_end: { values: "one" },
      terms: { values: "one" },
      account_owner: accountOwner,
      contact,
      supplies: { values: "many", relation: ["product", "tool"] },
      location,
    },
  },
  project: {
    aliases: "Projekt projet proyecto",
    attributes: {
      status: { values: "one" },
      goal: { values: "one" },
      deadline: { aliases: "due échéance plazo frist", values: "one" },
      owner: { ...owner, relation: ["person"] },
      member: { values: "many", relation: ["person", "team"] },
      customer: { values: "one", relation: ["customer"] },
      decision: { values: "many" },
      next_step: { values: "many" },
    },
  },
  product: {
    aliases: "Produkt produit producto",
    attributes: {
      description: { values: "one" },
      price: { values: "one" },
      status: { values: "one" },
      owner,
      feature: { values: "many" },
    },
  },
  tool: {
    aliases: "gereedschap Werkzeug outil herramienta",
    attributes: {
      purpose: { values: "one" },
      owner,
      used_by: usedBy,
      cost: { values: "one" },
    },
  },
  routine: {
    aliases: "task taak taken Aufgabe tâche tarea rutina",
    attributes: {
      purpose: { values: "one" },
      owner,
      frequency: { values: "one" },
      duration: { values: "one" },
      step: { values: "many" },
      variant: { values: "many" },
      wait: { values: "many" },
      evidence: { values: "one" },
      team,
      uses: {
        aliases: "use used gebruikt nutzt verwendet utiliza utilise",
        values: "many",
        relation: ["tool", "app", "workflow"],
      },
    },
  },
  app: {
    aliases: "application applicatie Anwendung aplicación",
    attributes: {
      purpose: { values: "one" },
      owner,
      used_by: usedBy,
    },
  },
  workflow: {
    aliases: "werkstroom werkstromen Arbeitsablauf Arbeitsabläufe flux flujo",
    attributes: {
      purpose: { values: "one" },
      owner,
      trigger: { values: "one" },
    },
  },
  connection: {
    aliases: "verbinding Verbindung connexion conexión",
    attributes: {
      purpose: { values: "one" },
      owner,
    },
  },
  term: {
    aliases: "begrip Begriff terme término",
    attributes: {
      definition: { values: "one" },
      synonym: { values: "many" },
    },
  },
} as const satisfies Vocabulary;

export type GraspEntityKind = keyof typeof graspVocabulary;
export type GraspMemoryAttribute = {
  [Kind in GraspEntityKind]: keyof (typeof graspVocabulary)[Kind]["attributes"];
}[GraspEntityKind];

export const isGraspKind = (kind: string): kind is GraspEntityKind =>
  Object.hasOwn(graspVocabulary, kind);
export const graspEntityKinds =
  Object.keys(graspVocabulary).filter(isGraspKind);
export const valueRules = Object.values(graspVocabulary).flatMap(
  ({ attributes }) =>
    Object.entries<AttributeRule>(attributes).flatMap(([name, rule]) =>
      rule.relation === undefined
        ? [{ name, many: rule.values === "many" }]
        : []
    )
);

export const isPersonalAttribute = (
  name: string | null | undefined,
  vocabulary: Vocabulary = graspVocabulary
): boolean => personalIn(name, vocabulary);
