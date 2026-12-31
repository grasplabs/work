import {
  accountDomainSchema,
  directoryErrors,
} from "@grasp-os/shared/directory";
import { z } from "zod";

import { providerFor } from "../credentials/providers.ts";

/** What Microsoft's discovery names as a tenant's issuer: its id in the path. */
const issuerSchema = z.object({ issuer: z.string() });
const microsoftIssuer =
  /^https:\/\/login\.microsoftonline\.com\/(?<tenant>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/v2\.0$/u;

/** How long Microsoft may take to say which tenant a domain is. */
const discoveryTimeoutMs = 10_000;

/**
 * The Entra tenant the domain `request` names belongs to, by Microsoft's
 * public OpenID discovery for it: what core pins another account's
 * connection to, as the company's own is (core's onboarding/directory.ts).
 * Asked here, as every call to the outside goes through connect. Only a
 * domain reaches the request's path, on Microsoft's host alone, and a
 * redirect is not followed. A tenant the directory's sign-in refuses
 * (`refusedTenants`, such as personal accounts') is no organization's.
 */
export const microsoftTenantOf = async (request: unknown): Promise<string> => {
  const domain = accountDomainSchema.safeParse(request);
  if (!domain.success) {
    throw directoryErrors.create("directory.invalid");
  }
  let response: Response;
  try {
    response = await fetch(
      `https://login.microsoftonline.com/${domain.data}/v2.0/.well-known/openid-configuration`,
      { redirect: "manual", signal: AbortSignal.timeout(discoveryTimeoutMs) }
    );
  } catch {
    throw directoryErrors.create("directory.provider_failed");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw directoryErrors.create("directory.unknown_domain");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw directoryErrors.create("directory.unknown_domain");
  }
  const issuer = issuerSchema.safeParse(body).data?.issuer;
  const tenant = microsoftIssuer.exec(issuer ?? "")?.groups?.tenant;
  const directory = providerFor("microsoft-directory");
  if (
    tenant === undefined ||
    directory?.kind !== "oauth" ||
    !directory.isTenant(tenant)
  ) {
    throw directoryErrors.create("directory.unknown_domain");
  }
  return tenant;
};
