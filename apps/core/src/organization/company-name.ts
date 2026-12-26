import { companyNameOf } from "@grasp-os/shared/organization";

import { signInConfig } from "../auth/config.ts";

/**
 * The company's name, for what people read, from the organization's stored
 * `name` (`companyNameOf`): its own, else the name staff gave the client in
 * Grasp's admin (`CLIENT_NAME`), else its first sign-in domain's. Null when
 * none gives one.
 */
export const companyNameIn = (
  env: Pick<Env, "CLIENT_NAME" | "SIGN_IN">,
  name: string
): string | null =>
  companyNameOf(
    name,
    signInConfig(env)?.domains ?? [],
    typeof env.CLIENT_NAME === "string" ? env.CLIENT_NAME : ""
  );
