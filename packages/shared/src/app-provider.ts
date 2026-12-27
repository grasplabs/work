import { z } from "zod";

import { directoryProviderSchema } from "./directory.ts";
import { placesProviderSchema } from "./document-places.ts";
import { hrProviderSchema } from "./hr.ts";

/**
 * Names no app may take: the directory's, the documents' and the HR
 * platform's admin connections (`./directory.ts`, `./document-places.ts`,
 * `./hr.ts`), which no connector's calls may use.
 */
const reservedProviderIds: ReadonlySet<string> = new Set([
  ...directoryProviderSchema.options,
  ...placesProviderSchema.options,
  ...hrProviderSchema.options,
]);

/**
 * An app a person signs in to, with OAuth 2.0, an API key or a login, as
 * its native connector's provider record describes it (runtime/connector's
 * `signInSchema`): `hubspot`, `sample-crm`. A suite is one too, whose
 * record pins its sign-in to the organization's tenant (runtime/connector's
 * `isSuite`): which names are suites is the release's to say. Whose token
 * a native connector's calls get.
 */
export const appProviderSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,62}$/u)
  .refine((id) => !reservedProviderIds.has(id), "A reserved provider name");

export type AppProvider = z.infer<typeof appProviderSchema>;
