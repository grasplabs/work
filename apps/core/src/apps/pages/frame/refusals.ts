import { dependencyErrors } from "@grasp-os/shared/dependencies";

import { inertAppPolicy } from "../../../http/security-headers.ts";

/** What a refusal of each status says, unless it says more. */
const refusalTexts = {
  403: "Not allowed",
  404: "Not found",
  429: "Too many requests",
} as const;

/**
 * What core answers for a module it won't serve, or a frame it can't: no
 * cache keeps it, as the next open may repair it.
 */
export const refused = (status: 403 | 404 | 429, text?: string): Response =>
  new Response(text ?? refusalTexts[status], {
    status,
    headers: {
      // Inert, whoever sends a frame to it (http/security-headers.ts).
      "content-security-policy": inertAppPolicy,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });

/**
 * A build's document or module refused as one of its packages was
 * revoked as harmful since it was staged, in the words a person reads.
 */
export const harmfulPackage = (): Response =>
  refused(403, dependencyErrors.create("dependency.revoked").message);
