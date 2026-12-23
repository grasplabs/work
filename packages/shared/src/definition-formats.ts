// The formats of the definitions Grasp stores and exports, each marked by
// the URL of its published JSON Schema, which every document names as its
// `$schema` (as a tsconfig.json or a package.json does): an App's
// definition, a workflow's, a Soul's and a definition package. The schemas are
// written from Grasp's own Zod schemas (scripts/definition-schemas.ts)
// into apps/schemas/public/schemas/, for editors and agents; Grasp's own
// check stays the authority.
//
// The version is in the URL (`app.v1.json`). While Grasp is developed it
// stays 1, and a breaking change is a hard cut: a stored definition whose
// hash checks out but that doesn't parse is outdated, whatever it names.
// The URL is the same in every deployment, since definitions move between
// deployments in packages.

const schemas = "https://joingrasp.app/schemas";

/** The `$schema` of an App's definition: `app/1`. */
export const appSchemaUrl = `${schemas}/app.v1.json` as const;

/** The `$schema` of a workflow's definition: `workflow/1`. */
export const workflowSchemaUrl = `${schemas}/workflow.v1.json` as const;

/** The `$schema` of a Soul's definition: `soul/1`. */
export const soulSchemaUrl = `${schemas}/soul.v1.json` as const;

/** The `$schema` of a definition package. */
export const packageSchemaUrl = `${schemas}/package.v1.json` as const;
