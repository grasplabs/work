import { z } from "zod";

import { appProviderSchema } from "./app-provider.ts";
import { identifierSchema } from "./ids.ts";
import { roleSchema } from "./roles.ts";

/** The signed-in person a request comes from, as core read them just now. */
export const connectionPersonSchema = z.strictObject({
  userId: identifierSchema,
  role: roleSchema,
  /** Grasp staff, signed in through Grasp's own Workspace. */
  staff: z.boolean(),
  /** The email they signed in with, verified by their IdP. */
  email: identifierSchema,
  /**
   * The IdP accounts they sign in with, by their subject at that provider
   * (the Entra object ID, the Google subject): a personal connection must
   * be to one of these, where they have one at that provider.
   */
  accounts: z
    .array(
      z.strictObject({
        provider: appProviderSchema,
        subject: identifierSchema,
      })
    )
    .max(8),
});

export type ConnectionPerson = z.infer<typeof connectionPersonSchema>;
