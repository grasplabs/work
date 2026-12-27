/**
 * What the create page reads before an organization is made: the domain
 * every organization's address ends in, and how a company's people sign
 * in, found from its email domain. Nothing of the deploy pipeline.
 */
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { detectSignIn } from "./sign-in-detect.ts";
import type { DetectedSignIn } from "./sign-in-detect.ts";

/**
 * What the create page needs before anything is typed: the domain every
 * organization's web address ends in, `<id>.<domain>`; null while the
 * admin has none.
 */
export const fetchCreateOptions = createServerFn({ method: "GET" }).handler(
  () => ({ clientDomain: configuredClientDomain(env) })
);

/** How a company's people sign in, found from its email domain (`detectSignIn`). */
export const detectSignInFn = createServerFn({ method: "GET" })
  .validator(z.object({ domain: z.string().max(253) }))
  .handler(
    async ({ data }): Promise<DetectedSignIn> => await detectSignIn(data.domain)
  );
