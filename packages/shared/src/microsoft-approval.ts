import type { Stage } from "./names.ts";
import { oauthRelayOrigin } from "./oauth-relay.ts";

// The Microsoft approval link: where a company's IT admin approves Grasp's
// four apps at Microsoft before its onboarding. The router serves it on
// its stage's auth host (apps/router/src/microsoft-approval.ts), and the
// admin gives staff the link for each organization.

/** The approval page's path on the auth host. */
export const microsoftApprovalPath = "/microsoft/approve";

/** The link for the company whose Microsoft tenant is `tenantId`, in `stage`. */
export const microsoftApprovalLink = (
  stage: Stage,
  tenantId: string
): string => {
  const link = new URL(microsoftApprovalPath, oauthRelayOrigin(stage));
  link.searchParams.set("tenant", tenantId);
  return link.href;
};
